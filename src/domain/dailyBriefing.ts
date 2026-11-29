import type { PersistedSnapshot } from '../services/persistence/contracts';
import { claimCategoryOf, isValidSavedClaimRecord, selectClaimReadiness } from './claims';
import { freezeClone, getRecordFingerprint } from './confirmation';
import { isISODate } from './date';
import {
  formatFollowUpBriefing,
  selectFollowUpSummary,
  selectFollowUpTasks,
  type FollowUpSummary,
} from './followUpPlanner';
import { numberToHindiWords } from './language/numberToWords';
import type { Beneficiary, Visit } from './types';

export type DueListSummary = Readonly<{
  completedIds: readonly string[];
  completedCount: number;
  remainingCount: number;
  totalCount: number;
  nextBeneficiary: Beneficiary | null;
}>;

export type DailyBriefing =
  | Readonly<{
    available: false;
    today: string;
  }>
  | Readonly<{
    available: true;
    today: string;
    month: string;
    demoList: true;
    savedTodayCount: number;
    todayQueuedCount: number;
    todayFailedCount: number;
    todayAwaitingAnmCount: number;
    todayVerifiedCount: number;
    excludedTodayCount: number;
    listCompletedCount: number;
    listRemainingCount: number;
    listTotalCount: number;
    nextBeneficiary: Beneficiary | null;
    monthlyRecordedCount: number;
    monthlyClaimReadyCount: number;
    monthlyExcludedCount: number;
    deliveredCorrectionCount: number;
    followUpSummary: FollowUpSummary;
  }>;

/** Shared pure due-list selector for Today UI and Daily Briefing / Assistant. */
export function selectDueListSummary(
  beneficiaries: readonly Beneficiary[],
  savedVisits: readonly Visit[],
): DueListSummary {
  const completedIds = beneficiaries
    .filter((beneficiary) =>
      savedVisits.some((visit) => visit.status === 'saved' && visit.beneficiaryId === beneficiary.id && visit.ancStage === beneficiary.ancStage))
    .map((beneficiary) => beneficiary.id);
  const doneSet = new Set(completedIds);
  const nextBeneficiary = beneficiaries
    .filter((beneficiary) => !doneSet.has(beneficiary.id))
    .sort((left, right) => left.dueDate.localeCompare(right.dueDate))[0] ?? null;

  return freezeClone({
    completedIds,
    completedCount: completedIds.length,
    remainingCount: beneficiaries.length - completedIds.length,
    totalCount: beneficiaries.length,
    nextBeneficiary,
  });
}

function recordKey(visit: Visit): string {
  return getRecordFingerprint({
    ...visit, syncStatus: 'not_queued', syncedAt: null,
    verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null,
  });
}

function sameEncounterIdentity(left: Visit, right: Visit): boolean {
  return left.id === right.id
    && left.beneficiaryId === right.beneficiaryId
    && left.visitType === right.visitType
    && left.ancStage === right.ancStage
    && left.visitDate === right.visitDate
    && left.createdAt === right.createdAt;
}

function resolveTodayGroupLatest(group: readonly Visit[]): Visit | null {
  if (group.some((v) => !isValidSavedClaimRecord(v) || claimCategoryOf(v) === null)) return null;
  const anchor = group[0]!;
  if (group.some((v) => !sameEncounterIdentity(anchor, v))) return null;

  const byRevision = new Map<number, Visit[]>();
  let maxRevision = -1;
  for (const visit of group) {
    const bucket = byRevision.get(visit.revision) ?? [];
    bucket.push(visit);
    byRevision.set(visit.revision, bucket);
    if (visit.revision > maxRevision) maxRevision = visit.revision;
  }
  for (const bucket of byRevision.values()) {
    if (new Set(bucket.map(recordKey)).size !== 1) return null;
  }
  const latestBucket = byRevision.get(maxRevision)!;
  let best = latestBucket[0]!;
  for (let i = 1; i < latestBucket.length; i += 1) {
    const candidate = latestBucket[i]!;
    if (claimCategoryOf(candidate) === 'verified' || (candidate.syncStatus === 'synced' && best.syncStatus !== 'synced')) {
      best = candidate;
    }
  }
  return best;
}

/** Pure daily operational + monthly administrative briefing selector. Never returns zeros for missing storage. */
export function selectDailyBriefing(
  snapshot: PersistedSnapshot | null,
  today: string,
): DailyBriefing {
  if (!isISODate(today)) throw new RangeError('Daily briefing requires a valid ISO calendar date.');
  if (!snapshot) return freezeClone({ available: false, today });

  const month = today.slice(0, 7);
  const correctionRequests = snapshot.correctionRequests ?? [];
  const visibleCorrections = correctionRequests.filter((req) => req.deliveredToLocal || req.status !== 'requested');
  const followUpCompletions = snapshot.followUpCompletions ?? [];
  const due = selectDueListSummary(snapshot.beneficiaries, snapshot.savedVisits);
  const monthly = selectClaimReadiness(snapshot.savedVisits, month, correctionRequests);
  const followUpTasks = selectFollowUpTasks(snapshot.savedVisits, visibleCorrections, followUpCompletions, today);
  const followUpSummary = selectFollowUpSummary(followUpTasks, today);
  const deliveredCorrectionCount = correctionRequests.filter(
    (req) => req.deliveredToLocal && req.status === 'requested',
  ).length;

  const todayGroups = new Map<string, Visit[]>();
  for (const visit of snapshot.savedVisits) {
    if (visit.status === 'working' || visit.visitDate !== today) continue;
    const group = todayGroups.get(visit.id) ?? [];
    group.push(visit);
    todayGroups.set(visit.id, group);
  }

  let savedTodayCount = 0;
  let todayQueuedCount = 0;
  let todayFailedCount = 0;
  let todayAwaitingAnmCount = 0;
  let todayVerifiedCount = 0;
  let excludedTodayCount = 0;

  for (const [, group] of todayGroups) {
    const latest = resolveTodayGroupLatest(group);
    if (!latest) {
      excludedTodayCount += 1;
      continue;
    }
    savedTodayCount += 1;
    const category = claimCategoryOf(latest)!;
    if (category === 'verified') todayVerifiedCount += 1;
    else if (category === 'syncedPending') todayAwaitingAnmCount += 1;
    else {
      todayQueuedCount += 1;
      if (latest.syncStatus === 'failed') todayFailedCount += 1;
    }
  }

  return freezeClone({
    available: true,
    today,
    month,
    demoList: true,
    savedTodayCount,
    todayQueuedCount,
    todayFailedCount,
    todayAwaitingAnmCount,
    todayVerifiedCount,
    excludedTodayCount,
    listCompletedCount: due.completedCount,
    listRemainingCount: due.remainingCount,
    listTotalCount: due.totalCount,
    nextBeneficiary: due.nextBeneficiary,
    monthlyRecordedCount: monthly.totals.recorded,
    monthlyClaimReadyCount: monthly.totals.claimReady,
    monthlyExcludedCount: monthly.excludedVisitIds.length,
    deliveredCorrectionCount,
    followUpSummary,
  });
}

function formatFollowUpSpokenHindi(summary: FollowUpSummary): string | null {
  if (summary.totalOpen === 0 && summary.completedTodayCount === 0) return null;
  if (summary.totalOpen === 0) {
    return `अभी कोई फॉलो-अप काम बाकी नहीं है, आज ${numberToHindiWords(summary.completedTodayCount)} फॉलो-अप पूरा हुआ है।`;
  }
  const parts: string[] = [];
  if (summary.overdueCount > 0) parts.push(`${numberToHindiWords(summary.overdueCount)} देर से`);
  if (summary.todayCount > 0) parts.push(`${numberToHindiWords(summary.todayCount)} आज के लिए`);
  if (summary.upcomingCount > 0) parts.push(`${numberToHindiWords(summary.upcomingCount)} आने वाले`);
  if (summary.completedTodayCount > 0) parts.push(`${numberToHindiWords(summary.completedTodayCount)} आज पूरे हुए`);
  return `फॉलो-अप सूची में ${parts.join(', ')} हैं।`;
}

/** Deterministic visible and Hindi spoken briefing strictly matching derived counts. */
export function formatDailyBriefing(
  briefing: DailyBriefing,
  locale: 'hi' | 'en',
): { text: string; spokenHindi: string } {
  if (!briefing.available) {
    return {
      text: locale === 'en'
        ? 'Local records are unavailable right now; counts could not be loaded.'
        : 'स्थानीय रिकॉर्ड अभी उपलब्ध नहीं हैं; गिनती नहीं पढ़ी जा सकी।',
      spokenHindi: 'स्थानीय रिकॉर्ड अभी उपलब्ध नहीं हैं।',
    };
  }

  const hasFollowUpActivity =
    briefing.followUpSummary.totalOpen > 0 || briefing.followUpSummary.completedTodayCount > 0;

  const enParts = [
    `Today you saved ${briefing.savedTodayCount} visit${briefing.savedTodayCount === 1 ? '' : 's'}.`,
    `${briefing.listRemainingCount} of ${briefing.listTotalCount} remain in the demo list.`,
    briefing.todayQueuedCount > 0
      ? `${briefing.todayQueuedCount} saved today still awaiting sync${briefing.todayFailedCount ? ` (${briefing.todayFailedCount} failed)` : ''}.`
      : 'All visits saved today are synced.',
    ...(briefing.todayAwaitingAnmCount > 0 ? [`${briefing.todayAwaitingAnmCount} saved today awaiting ANM review.`] : []),
    `This month, ${briefing.monthlyClaimReadyCount} record${briefing.monthlyClaimReadyCount === 1 ? ' is' : 's are'} documentation-ready.`,
    ...(briefing.deliveredCorrectionCount > 0
      ? [`${briefing.deliveredCorrectionCount} correction request${briefing.deliveredCorrectionCount === 1 ? '' : 's'} pending from ANM.`]
      : []),
    ...(hasFollowUpActivity ? [formatFollowUpBriefing(briefing.followUpSummary, 'en')] : []),
  ];

  const hiParts = [
    `आज आपने ${briefing.savedTodayCount} मुलाक़ातें दर्ज की हैं।`,
    `डेमो सूची में ${briefing.listRemainingCount} मुलाक़ातें बाकी हैं।`,
    briefing.todayQueuedCount > 0
      ? `आज के ${briefing.todayQueuedCount} रिकॉर्ड का सिंक बाकी है${briefing.todayFailedCount ? ` (${briefing.todayFailedCount} विफल)` : ''}।`
      : 'आज के सभी दर्ज रिकॉर्ड सिंक हैं।',
    ...(briefing.todayAwaitingAnmCount > 0 ? [`आज के ${briefing.todayAwaitingAnmCount} रिकॉर्ड ANM समीक्षा बाकी हैं।`] : []),
    `इस महीने ${briefing.monthlyClaimReadyCount} रिकॉर्ड दस्तावेज़ी समीक्षा पूरी कर चुके हैं।`,
    ...(briefing.deliveredCorrectionCount > 0
      ? [`ANM से ${briefing.deliveredCorrectionCount} सुधार अनुरोध बाकी हैं।`]
      : []),
    ...(hasFollowUpActivity ? [formatFollowUpBriefing(briefing.followUpSummary, 'hi')] : []),
  ];

  const spokenFollowUp = formatFollowUpSpokenHindi(briefing.followUpSummary);
  const spokenParts = [
    `आज आपने ${numberToHindiWords(briefing.savedTodayCount)} मुलाकातें दर्ज की हैं।`,
    `डेमो सूची में ${numberToHindiWords(briefing.listRemainingCount)} मुलाकातें बाकी हैं।`,
    ...(briefing.todayQueuedCount > 0 ? [`आज के ${numberToHindiWords(briefing.todayQueuedCount)} रिकॉर्ड का सिंक बाकी है।`] : []),
    ...(briefing.todayAwaitingAnmCount > 0 ? [`आज के ${numberToHindiWords(briefing.todayAwaitingAnmCount)} रिकॉर्ड समीक्षा के लिए बाकी हैं।`] : []),
    `इस महीने ${numberToHindiWords(briefing.monthlyClaimReadyCount)} रिकॉर्ड दस्तावेज़ी समीक्षा पूरी कर चुके हैं।`,
    ...(briefing.deliveredCorrectionCount > 0
      ? [`ANM से ${numberToHindiWords(briefing.deliveredCorrectionCount)} सुधार अनुरोध बाकी हैं।`]
      : []),
    ...(spokenFollowUp ? [spokenFollowUp] : []),
  ];

  return {
    text: (locale === 'en' ? enParts : hiParts).join(' '),
    spokenHindi: spokenParts.join(' '),
  };
}
