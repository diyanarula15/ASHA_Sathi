import { dateInTimeZone, systemClock, type Clock } from './clock';
import type { Beneficiary, Field, Visit } from './types';

function missingField<T>(): Field<T> {
  return {
    value: null,
    state: 'missing',
    source: null,
    evidence: [],
    version: 0,
    confirmedVersion: null,
    confirmedAt: null,
  };
}

export type DraftDependencies = {
  clock?: Clock;
  createId?: () => string;
};

/**
 * A fresh draft takes identity and ANC stage only from its selected beneficiary.
 * No previous visit or transcript is accepted, preventing cross-patient reuse.
 */
export function createWorkingDraft(
  beneficiary: Beneficiary,
  {
    clock = systemClock,
    createId = () => crypto.randomUUID(),
  }: DraftDependencies = {},
): Visit {
  const now = clock();

  return {
    id: createId(),
    revision: 1,
    beneficiaryId: beneficiary.id,
    visitType: beneficiary.visitType,
    ancStage: beneficiary.ancStage,
    visitDate: dateInTimeZone(now),
    createdAt: now.toISOString(),
    savedAt: null,
    monthsPregnant: missingField<number>(),
    bp: missingField<{ systolic: number; diastolic: number }>(),
    followUpDate: missingField<string>(),
    symptoms: missingField<string[]>(),
    medicinesGiven: missingField<string[]>(),
    notes: '',
    transcript: '',
    flags: [],
    ruleVersion: '',
    status: 'working',
    syncStatus: 'not_queued',
    verificationStatus: 'not_submitted',
    syncedAt: null,
    verifiedAt: null,
    verifiedRevision: null,
  };
}
