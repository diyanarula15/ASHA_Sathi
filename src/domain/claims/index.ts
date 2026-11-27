import { freezeClone, getRecordFingerprint } from '../confirmation';
import { isISODate, isUTCInstant } from '../date';
import { REQUIRED_FIELD_ORDER, type ClinicalField } from '../engineContracts';
import type { AncStage, Field, Visit } from '../types';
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

type Category = 'localQueued' | 'syncedPending' | 'verified';
const STAGES = [1, 2, 3, 4] as const;
const OPTIONAL_FIELDS = ['symptoms', 'medicinesGiven'] as const;
const CATEGORY_RANK: Record<Category, number> = { localQueued: 0, syncedPending: 1, verified: 2 };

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

function validSavedRecord(visit: Visit): boolean {
  return typeof visit.id === 'string' && visit.id.trim().length > 0
    && typeof visit.beneficiaryId === 'string' && visit.beneficiaryId.trim().length > 0
    && visit.status === 'saved' && visit.visitType === 'ANC' && visit.revision === 1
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

function categoryOf(visit: Visit): Category | null {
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

function immutableRecordKey(visit: Visit): string {
  // Only workflow progression may differ across repeated local/mock-remote representations.
  return getRecordFingerprint({
    ...visit, syncStatus: 'not_queued', syncedAt: null,
    verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null,
  });
}

function count(counters: ClaimCounters, category: Category): void {
  counters.recorded += 1;
  counters[category] += 1;
  if (category === 'verified') counters.claimReady += 1;
}

/** Pure projection only. It does not save, sync, verify, submit or calculate an incentive. */
export function selectMonthlyClaims(visits: readonly Visit[], month: string): ClaimSummary {
  if (!/^\d{4}-\d{2}$/.test(month) || !isISODate(`${month}-01`)) {
    throw new RangeError('Claim month must be a valid YYYY-MM calendar month.');
  }
  const totals = emptyCounters();
  const byStage: Record<AncStage, ClaimCounters> = {
    1: emptyCounters(), 2: emptyCounters(), 3: emptyCounters(), 4: emptyCounters(),
  };
  const excluded = new Set<string>();
  const groups = new Map<string, Visit[]>();
  for (const visit of visits) {
    if (visit.status === 'working') continue;
    const group = groups.get(visit.id) ?? [];
    group.push(visit);
    groups.set(visit.id, group);
  }
  for (const [id, group] of groups) {
    const categories = group.map(categoryOf);
    if (group.some((visit) => !validSavedRecord(visit)) || categories.some((category) => category === null)
      || new Set(group.map(immutableRecordKey)).size !== 1) {
      excluded.add(id);
      continue;
    }
    const record = group[0]!;
    if (record.visitDate.slice(0, 7) !== month) continue;
    const category = (categories as Category[]).reduce((highest, next) =>
      CATEGORY_RANK[next] > CATEGORY_RANK[highest] ? next : highest);
    count(totals, category);
    count(byStage[record.ancStage], category);
  }
  return freezeClone({ month, totals, byStage, excludedVisitIds: [...excluded].sort() });
}
