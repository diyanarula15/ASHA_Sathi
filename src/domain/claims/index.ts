import { freezeClone, getRecordFingerprint } from '../confirmation';
import { isISODate, isUTCInstant } from '../date';
import { REQUIRED_FIELD_ORDER, type ClinicalField } from '../engineContracts';
import { numberToHindiWords } from '../language/numberToWords';
import type { AncStage, CorrectionRequest, Field, Visit } from '../types';
import { validateClinicalField } from '../validation';

export type ClaimCounters = {
  recorded: number;
  localQueued: number;
  syncedPending: number;
  verified: number;
  claimReady: number;
  amount: null;
};

export type ClaimSummary = {
  month: string;
  totals: ClaimCounters;
  byStage: Record<AncStage, ClaimCounters>;
  /** Malformed saved records or conflicting same-ID representations, never silently counted. */
  excludedVisitIds: string[];
};

export type ClaimCategory = 'localQueued' | 'syncedPending' | 'verified';
export type ClaimReadinessReason =
  | 'queued'
  | 'syncing'
  | 'sync_failed'
  | 'awaiting_anm'
  | 'correction_requested'
  | 'correction_resubmission_pending_sync'
  | 'documentation_ready';

export type ClaimReadinessItem = Readonly<{
  visitId: string;
  beneficiaryId: string;
  ancStage: AncStage;
  visitDate: string;
  category: ClaimCategory;
  reason: ClaimReadinessReason;
  syncStatus: Visit['syncStatus'];
  flagged: boolean;
}>;

export type ClaimReadinessSummary = ClaimSummary & {
  items: readonly ClaimReadinessItem[];
};

const STAGES = [1, 2, 3, 4] as const;
const OPTIONAL_FIELDS = ['symptoms', 'medicinesGiven'] as const;
const CATEGORY_RANK: Record<ClaimCategory, number> = { localQueued: 0, syncedPending: 1, verified: 2 };

function emptyCounters(): ClaimCounters {
  return { recorded: 0, localQueued: 0, syncedPending: 0, verified: 0, claimReady: 0, amount: null };
}

function confirmedSavedField(visit: Visit, name: ClinicalField): boolean {
  const field: Field<unknown> = visit[name];
  return field.state === 'confirmed' && Number.isSafeInteger(field.version) && field.version >= 1
    && field.confirmedVersion === field.version && isUTCInstant(field.confirmedAt)
    && Date.parse(field.confirmedAt) >= Date.parse(visit.createdAt)
    && Date.parse(field.confirmedAt) <= Date.parse(visit.savedAt!)
    && ['browser', 'sample', 'typed', 'keypad'].includes(field.source ?? '')
    && Array.isArray(field.evidence) && field.evidence.length > 0
    && Array.from(field.evidence).every((text) => typeof text === 'string' && text.trim().length > 0)
    && validateClinicalField(name, field.value, visit.visitDate).valid;
}

export function isValidSavedClaimRecord(visit: Visit): boolean {
  return typeof visit.id === 'string' && visit.id.trim().length > 0
    && typeof visit.beneficiaryId === 'string' && visit.beneficiaryId.trim().length > 0
    && visit.status === 'saved' && visit.visitType === 'ANC'
    && Number.isSafeInteger(visit.revision) && visit.revision >= 1
    && STAGES.includes(visit.ancStage) && isISODate(visit.visitDate)
    && isUTCInstant(visit.createdAt) && isUTCInstant(visit.savedAt)
    && Date.parse(visit.savedAt) >= Date.parse(visit.createdAt)
    && ['not_submitted', 'pending', 'verified'].includes(visit.verificationStatus)
    && typeof visit.notes === 'string' && typeof visit.transcript === 'string'
    && REQUIRED_FIELD_ORDER.every((name) => confirmedSavedField(visit, name))
    && OPTIONAL_FIELDS.every((name) => {
      const field = visit[name];
      return field.value === null && field.state === 'missing' || confirmedSavedField(visit, name);
    });
}

export function claimCategoryOf(visit: Visit): ClaimCategory | null {
  if (visit.syncStatus === 'queued' || visit.syncStatus === 'failed' || visit.syncStatus === 'syncing') {
    return visit.syncedAt === null ? 'localQueued' : null;
  }
  if (visit.syncStatus !== 'synced' || !isUTCInstant(visit.syncedAt)
    || Date.parse(visit.syncedAt) < Date.parse(visit.savedAt!)) return null;
  // Invalid/stale verification stays pending; neither a status label nor a timestamp alone is enough.
  return visit.verificationStatus === 'verified' && visit.verifiedRevision === visit.revision
    && isUTCInstant(visit.verifiedAt) && Date.parse(visit.verifiedAt) >= Date.parse(visit.syncedAt)
    ? 'verified' : 'syncedPending';
}

function sameEncounterIdentity(left: Visit, right: Visit): boolean {
  return left.id === right.id
    && left.beneficiaryId === right.beneficiaryId
    && left.visitType === right.visitType
    && left.ancStage === right.ancStage
    && left.visitDate === right.visitDate
    && left.createdAt === right.createdAt;
}

function immutableRecordKey(visit: Visit): string {
  // Only workflow progression may differ across repeated local/mock-remote representations.
  return getRecordFingerprint({
    ...visit, syncStatus: 'not_queued', syncedAt: null,
    verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null,
  });
}

function count(counters: ClaimCounters, category: ClaimCategory): void {
  counters.recorded += 1;
  counters[category] += 1;
  if (category === 'verified') counters.claimReady += 1;
}

function reasonFor(
  category: ClaimCategory,
  visit: Visit,
  correctionRequests: readonly CorrectionRequest[],
): ClaimReadinessReason {
  if (category === 'verified') return 'documentation_ready';
  const activeCorrection = correctionRequests.find(
    (req) => req.visitId === visit.id && req.status !== 'resolved_after_sync',
  );
  if (category === 'syncedPending') {
    if (
      activeCorrection?.status === 'requested'
      && activeCorrection.deliveredToLocal
      && activeCorrection.targetRevision === visit.revision
    ) {
      return 'correction_requested';
    }
    if (activeCorrection?.status === 'resubmitted_locally') {
      return 'correction_resubmission_pending_sync';
    }
    return 'awaiting_anm';
  }
  if (activeCorrection?.status === 'resubmitted_locally' && activeCorrection.replacementRevision === visit.revision) {
    return 'correction_resubmission_pending_sync';
  }
  if (visit.syncStatus === 'failed') return 'sync_failed';
  if (visit.syncStatus === 'syncing') return 'syncing';
  return 'queued';
}

function resolveCanonicalRevisionGroup(group: readonly Visit[]): { visit: Visit; category: ClaimCategory } | null {
  if (group.some((visit) => !isValidSavedClaimRecord(visit) || claimCategoryOf(visit) === null)) {
    return null;
  }
  const anchor = group[0]!;
  if (group.some((visit) => !sameEncounterIdentity(anchor, visit))) {
    return null;
  }

  const byRevision = new Map<number, Visit[]>();
  let maxRevision = -1;
  for (const visit of group) {
    const bucket = byRevision.get(visit.revision) ?? [];
    bucket.push(visit);
    byRevision.set(visit.revision, bucket);
    if (visit.revision > maxRevision) maxRevision = visit.revision;
  }

  // Every revision present must have a single consistent clinical payload; conflicting payloads at the same revision exclude the visit.
  for (const bucket of byRevision.values()) {
    if (new Set(bucket.map(immutableRecordKey)).size !== 1) {
      return null;
    }
  }

  const latestBucket = byRevision.get(maxRevision)!;
  let winning = latestBucket[0]!;
  let bestCategory = claimCategoryOf(winning)!;
  for (let index = 1; index < latestBucket.length; index += 1) {
    const candidateVisit = latestBucket[index]!;
    const candidateCategory = claimCategoryOf(candidateVisit)!;
    if (CATEGORY_RANK[candidateCategory] > CATEGORY_RANK[bestCategory]) {
      bestCategory = candidateCategory;
      winning = candidateVisit;
    }
  }
  return { visit: winning, category: bestCategory };
}

function classifyMonthlyClaims(
  visits: readonly Visit[],
  month: string,
  correctionRequests: readonly CorrectionRequest[] = [],
): ClaimReadinessSummary {
  if (!/^\d{4}-\d{2}$/.test(month) || !isISODate(`${month}-01`)) {
    throw new RangeError('Claim month must be a valid YYYY-MM calendar month.');
  }
  const totals = emptyCounters();
  const byStage: Record<AncStage, ClaimCounters> = {
    1: emptyCounters(), 2: emptyCounters(), 3: emptyCounters(), 4: emptyCounters(),
  };
  const excluded = new Set<string>();
  const items: ClaimReadinessItem[] = [];
  const groups = new Map<string, Visit[]>();
  for (const visit of visits) {
    if (visit.status === 'working') continue;
    const group = groups.get(visit.id) ?? [];
    group.push(visit);
    groups.set(visit.id, group);
  }
  for (const [id, group] of groups) {
    const resolved = resolveCanonicalRevisionGroup(group);
    if (!resolved) {
      excluded.add(id);
      continue;
    }
    const { visit: winning, category: bestCategory } = resolved;
    if (winning.visitDate.slice(0, 7) !== month) continue;
    count(totals, bestCategory);
    count(byStage[winning.ancStage], bestCategory);
    items.push({
      visitId: id,
      beneficiaryId: winning.beneficiaryId,
      ancStage: winning.ancStage,
      visitDate: winning.visitDate,
      category: bestCategory,
      reason: reasonFor(bestCategory, winning, correctionRequests),
      syncStatus: winning.syncStatus,
      flagged: winning.flags.length > 0,
    });
  }
  items.sort((left, right) => right.visitDate.localeCompare(left.visitDate) || right.visitId.localeCompare(left.visitId));
  return freezeClone({ month, totals, byStage, items, excludedVisitIds: [...excluded].sort() });
}

/** Pure projection only. It does not save, sync, verify, submit or calculate an incentive. */
export function selectMonthlyClaims(visits: readonly Visit[], month: string): ClaimSummary {
  const { totals, byStage, excludedVisitIds } = classifyMonthlyClaims(visits, month);
  return freezeClone({ month, totals, byStage, excludedVisitIds: [...excludedVisitIds] });
}

/** Exposes canonical totals plus per-record readiness explanations for Claim Intelligence. */
export function selectClaimReadiness(
  visits: readonly Visit[],
  month: string,
  correctionRequests: readonly CorrectionRequest[] = [],
): ClaimReadinessSummary {
  return classifyMonthlyClaims(visits, month, correctionRequests);
}

/** Generates honest grouped blocker summary without estimating amounts or payouts. */
export function formatClaimBlockers(
  readiness: ClaimReadinessSummary,
  locale: 'hi' | 'en',
): { text: string; spokenHindi: string } {
  const { recorded, localQueued, syncedPending, verified } = readiness.totals;
  const failed = readiness.items.filter((item) => item.reason === 'sync_failed').length;
  const correctionRequested = readiness.items.filter((item) => item.reason === 'correction_requested').length;
  const correctionPendingSync = readiness.items.filter(
    (item) => item.reason === 'correction_resubmission_pending_sync',
  ).length;
  const excluded = readiness.excludedVisitIds.length;

  if (recorded === 0 && excluded === 0) {
    return {
      text: locale === 'en'
        ? 'No saved visits found for this month yet.'
        : 'इस महीने अभी कोई मुलाक़ात दर्ज नहीं हुई है।',
      spokenHindi: 'इस महीने अभी कोई मुलाक़ात दर्ज नहीं हुई है।',
    };
  }
  if (localQueued === 0 && syncedPending === 0 && excluded === 0 && verified > 0) {
    return {
      text: locale === 'en'
        ? `All ${verified} recorded visits are verified and documentation-ready.`
        : `सभी ${verified} दर्ज रिकॉर्ड सत्यापित होकर दस्तावेज़ी दावा-योग्य हैं।`,
      spokenHindi: `इस महीने के सभी ${numberToHindiWords(verified)} रिकॉर्ड दस्तावेज़ी समीक्षा पूरी कर चुके हैं।`,
    };
  }

  const textParts: string[] = [];
  const spokenParts: string[] = [];
  if (localQueued > 0) {
    const localNotesEn: string[] = [];
    if (failed > 0) localNotesEn.push(`${failed} failed`);
    if (correctionPendingSync > 0) localNotesEn.push(`${correctionPendingSync} correction resubmission pending sync`);
    const localNotesHi: string[] = [];
    if (failed > 0) localNotesHi.push(`जिनमें ${failed} सिंक विफल हैं`);
    if (correctionPendingSync > 0) localNotesHi.push(`${correctionPendingSync} सुधार के बाद सिंक बाकी हैं`);

    textParts.push(locale === 'en'
      ? `${localQueued} waiting to sync${localNotesEn.length > 0 ? ` (${localNotesEn.join(', ')})` : ''}`
      : `${localQueued} रिकॉर्ड सिंक होने बाकी हैं${localNotesHi.length > 0 ? ` (${localNotesHi.join(', ')})` : ''}`);

    spokenParts.push(
      `${numberToHindiWords(localQueued)} रिकॉर्ड सिंक होने बाकी हैं${
        correctionPendingSync > 0 ? ` जिनमें ${numberToHindiWords(correctionPendingSync)} सुधार के बाद सिंक बाकी हैं` : ''
      }`,
    );
  }
  if (syncedPending > 0) {
    const pendingNoteEn = correctionRequested > 0 ? ` (${correctionRequested} correction requested)` : '';
    const pendingNoteHi = correctionRequested > 0 ? ` (जिनमें ${correctionRequested} में सुधार माँगा गया है)` : '';
    textParts.push(locale === 'en'
      ? `${syncedPending} awaiting ANM verification${pendingNoteEn}`
      : `${syncedPending} ANM समीक्षा का इंतज़ार कर रहे हैं${pendingNoteHi}`);
    spokenParts.push(
      `${numberToHindiWords(syncedPending)} ANM समीक्षा का इंतज़ार कर रहे हैं${
        correctionRequested > 0 ? ` जिनमें ${numberToHindiWords(correctionRequested)} में सुधार माँगा गया है` : ''
      }`,
    );
  }
  if (excluded > 0) {
    textParts.push(locale === 'en'
      ? `${excluded} excluded due to incomplete/conflicting data`
      : `${excluded} अधूरे या अलग रिकॉर्ड गिनती से बाहर हैं`);
    spokenParts.push(`${numberToHindiWords(excluded)} रिकॉर्ड जाँच के लिए बाहर रखे गए हैं`);
  }
  if (verified > 0) {
    textParts.push(locale === 'en' ? `${verified} documentation-ready` : `${verified} दस्तावेज़ी दावा-योग्य हैं`);
  }

  return {
    text: locale === 'en' ? `${textParts.join(', ')}.` : `${textParts.join(' और ')}।`,
    spokenHindi: spokenParts.length > 0
      ? `${spokenParts.join(' और ')}।`
      : `इस महीने ${numberToHindiWords(verified)} रिकॉर्ड दस्तावेज़ी समीक्षा पूरी कर चुके हैं।`,
  };
}
