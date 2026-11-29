import { dateInTimeZone } from './clock';
import { isISODate, isUTCInstant } from './date';
import type { CorrectionRequest, FollowUpCompletion, Visit } from './types';
import { validateClinicalField } from './validation';

export type FollowUpTaskStatus = 'overdue' | 'today' | 'upcoming' | 'completed';

export type FollowUpTask = Readonly<{
  id: string;
  sourceVisitId: string;
  sourceRevision: number;
  beneficiaryId: string;
  visitDate: string;
  dueDate: string;
  overdueDays: number;
  status: FollowUpTaskStatus;
  sourceSyncStatus: Visit['syncStatus'];
  awaitingDateCorrection: boolean;
  completedByVisitId: string | null;
  completedAt: string | null;
}>;

export type FollowUpSummary = Readonly<{
  today: string;
  totalOpen: number;
  overdueCount: number;
  todayCount: number;
  upcomingCount: number;
  completedTodayCount: number;
  awaitingCorrectionCount: number;
  nextTask: FollowUpTask | null;
}>;

const STATUS_RANK: Record<FollowUpTaskStatus, number> = {
  overdue: 0,
  today: 1,
  upcoming: 2,
  completed: 3,
};

export function followUpTaskId(sourceVisitId: string): string {
  return `followup:${sourceVisitId}`;
}

function isoDayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / 86_400_000);
}

/** Pure IST/ISO calendar-day difference: `toDate - fromDate`. */
export function calendarDayDiff(fromDate: string, toDate: string): number {
  if (!isISODate(fromDate) || !isISODate(toDate)) {
    throw new RangeError('Calendar day diff requires valid ISO dates.');
  }
  return isoDayNumber(toDate) - isoDayNumber(fromDate);
}

function isConfirmedValidFollowUp(visit: Visit): visit is Visit & { followUpDate: { value: string } } {
  const field = visit.followUpDate;
  return visit.status === 'saved'
    && Number.isSafeInteger(visit.revision) && visit.revision >= 1
    && isISODate(visit.visitDate)
    && field.state === 'confirmed'
    && field.confirmedVersion === field.version
    && typeof field.value === 'string'
    && isISODate(field.value)
    && validateClinicalField('followUpDate', field.value, visit.visitDate).valid;
}

function resolveCanonicalVisits(visits: readonly Visit[]): Visit[] {
  const byId = new Map<string, Visit | null>();
  for (const visit of visits) {
    if (visit.status !== 'saved' || !Number.isSafeInteger(visit.revision) || visit.revision < 1) continue;
    const prev = byId.get(visit.id);
    if (prev === null) continue;
    if (!prev) {
      byId.set(visit.id, visit);
      continue;
    }
    if (visit.revision > prev.revision) {
      byId.set(visit.id, visit);
    } else if (visit.revision === prev.revision && visit.beneficiaryId === prev.beneficiaryId && visit.savedAt === prev.savedAt) {
      // Keep the synced/verified copy when given duplicate representations of the same revision.
      if (visit.syncStatus === 'synced' && prev.syncStatus !== 'synced') byId.set(visit.id, visit);
    } else if (visit.revision < prev.revision) {
      continue;
    } else {
      byId.set(visit.id, null);
    }
  }
  return [...byId.values()].filter((visit): visit is Visit => visit !== null);
}

/** Derive actionable follow-up tasks directly from committed authoritative visits & completions. */
export function selectFollowUpTasks(
  savedVisits: readonly Visit[],
  correctionRequests: readonly CorrectionRequest[] = [],
  completions: readonly FollowUpCompletion[] = [],
  today: string,
): FollowUpTask[] {
  if (!isISODate(today)) throw new RangeError('Follow-up planner requires a valid IST calendar date.');
  const canonical = resolveCanonicalVisits(savedVisits);
  const byId = new Map(canonical.map((visit) => [visit.id, visit]));
  const completionsBySource = new Map<string, FollowUpCompletion>();
  for (const item of completions) {
    const completedBy = item.completedByVisitId ? byId.get(item.completedByVisitId) : undefined;
    const sourceVisit = item.sourceVisitId ? byId.get(item.sourceVisitId) : undefined;
    if (item.sourceVisitId && item.completedByVisitId && item.sourceVisitId !== item.completedByVisitId
      && completedBy && sourceVisit && completedBy.beneficiaryId === sourceVisit.beneficiaryId
      && isISODate(item.dueDateAtCompletion) && isUTCInstant(item.completedAt)) {
      completionsBySource.set(item.sourceVisitId, item);
    }
  }

  const tasks: FollowUpTask[] = [];
  const emittedIds = new Set<string>();

  for (const visit of canonical) {
    const id = followUpTaskId(visit.id);
    const completion = completionsBySource.get(visit.id);
    if (completion) {
      emittedIds.add(visit.id);
      tasks.push(Object.freeze({
        id,
        sourceVisitId: visit.id,
        sourceRevision: completion.sourceRevisionAtCompletion,
        beneficiaryId: visit.beneficiaryId,
        visitDate: visit.visitDate,
        dueDate: completion.dueDateAtCompletion,
        overdueDays: 0,
        status: 'completed',
        sourceSyncStatus: visit.syncStatus,
        awaitingDateCorrection: false,
        completedByVisitId: completion.completedByVisitId,
        completedAt: completion.completedAt,
      }));
      continue;
    }
    if (!isConfirmedValidFollowUp(visit)) continue;

    const dueDate = visit.followUpDate.value;
    const diff = calendarDayDiff(today, dueDate);
    const status: FollowUpTaskStatus = diff < 0 ? 'overdue' : diff === 0 ? 'today' : 'upcoming';
    const awaitingDateCorrection = correctionRequests.some((req) =>
      req.visitId === visit.id
      && req.status !== 'resolved_after_sync'
      && req.fields.includes('followUpDate'));

    emittedIds.add(visit.id);
    tasks.push(Object.freeze({
      id,
      sourceVisitId: visit.id,
      sourceRevision: visit.revision,
      beneficiaryId: visit.beneficiaryId,
      visitDate: visit.visitDate,
      dueDate,
      overdueDays: diff < 0 ? -diff : 0,
      status,
      sourceSyncStatus: visit.syncStatus,
      awaitingDateCorrection,
      completedByVisitId: null,
      completedAt: null,
    }));
  }

  // Defensive: keep orphaned completion rows visible if matching source exists wasn't already covered.
  for (const [sourceId, completion] of completionsBySource) {
    if (emittedIds.has(sourceId)) continue;
    const visit = byId.get(sourceId);
    if (!visit) continue;
    tasks.push(Object.freeze({
      id: completion.taskId || followUpTaskId(sourceId),
      sourceVisitId: sourceId,
      sourceRevision: completion.sourceRevisionAtCompletion,
      beneficiaryId: visit.beneficiaryId,
      visitDate: visit.visitDate,
      dueDate: completion.dueDateAtCompletion,
      overdueDays: 0,
      status: 'completed',
      sourceSyncStatus: visit.syncStatus,
      awaitingDateCorrection: false,
      completedByVisitId: completion.completedByVisitId,
      completedAt: completion.completedAt,
    }));
  }

  return tasks.sort((left, right) => {
    const rankDiff = STATUS_RANK[left.status] - STATUS_RANK[right.status];
    if (rankDiff !== 0) return rankDiff;
    const dateDiff = left.dueDate.localeCompare(right.dueDate);
    if (dateDiff !== 0) return dateDiff;
    return left.id.localeCompare(right.id);
  });
}

export function selectNextFollowUp(tasks: readonly FollowUpTask[]): FollowUpTask | null {
  return tasks.find((task) => task.status !== 'completed') ?? null;
}

export function selectFollowUpSummary(
  tasks: readonly FollowUpTask[],
  today: string,
): FollowUpSummary {
  let overdueCount = 0;
  let todayCount = 0;
  let upcomingCount = 0;
  let completedTodayCount = 0;
  let awaitingCorrectionCount = 0;
  for (const task of tasks) {
    if (task.status === 'overdue') overdueCount += 1;
    else if (task.status === 'today') todayCount += 1;
    else if (task.status === 'upcoming') upcomingCount += 1;
    else if (task.status === 'completed' && task.completedAt && isUTCInstant(task.completedAt)) {
      if (dateInTimeZone(new Date(task.completedAt)) === today) completedTodayCount += 1;
    }
    if (task.status !== 'completed' && task.awaitingDateCorrection) awaitingCorrectionCount += 1;
  }
  return Object.freeze({
    today,
    totalOpen: overdueCount + todayCount + upcomingCount,
    overdueCount,
    todayCount,
    upcomingCount,
    completedTodayCount,
    awaitingCorrectionCount,
    nextTask: selectNextFollowUp(tasks),
  });
}

export function formatFollowUpBriefing(
  summary: FollowUpSummary,
  locale: 'hi' | 'en',
): string {
  if (summary.totalOpen === 0) {
    return locale === 'en'
      ? `No scheduled follow-up tasks are open.${summary.completedTodayCount > 0 ? ` ${summary.completedTodayCount} follow-up completed today.` : ''}`
      : `अभी कोई फॉलो-अप काम बाकी नहीं है।${summary.completedTodayCount > 0 ? ` आज ${summary.completedTodayCount} फॉलो-अप पूरा हुआ है।` : ''}`;
  }
  if (locale === 'en') {
    const parts: string[] = [];
    if (summary.overdueCount > 0) parts.push(`${summary.overdueCount} overdue`);
    if (summary.todayCount > 0) parts.push(`${summary.todayCount} due today`);
    if (summary.upcomingCount > 0) parts.push(`${summary.upcomingCount} upcoming`);
    if (summary.completedTodayCount > 0) parts.push(`${summary.completedTodayCount} completed today`);
    return `Follow-up schedule: ${parts.join(', ')}.`;
  }
  const parts: string[] = [];
  if (summary.overdueCount > 0) parts.push(`${summary.overdueCount} देर से`);
  if (summary.todayCount > 0) parts.push(`${summary.todayCount} आज के लिए`);
  if (summary.upcomingCount > 0) parts.push(`${summary.upcomingCount} आने वाले`);
  if (summary.completedTodayCount > 0) parts.push(`${summary.completedTodayCount} आज पूरे हुए`);
  return `फॉलो-अप सूची में ${parts.join(', ')} हैं।`;
}
