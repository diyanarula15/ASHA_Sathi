import { getRecordFingerprint } from '../../domain/confirmation';
import { isISODate, isUTCInstant } from '../../domain/date';
import { REQUIRED_FIELD_ORDER, type ClinicalField } from '../../domain/engineContracts';
import { summarizeFindings } from '../../domain/findings';
import { evaluateProvisionalReview } from '../../domain/rules';
import type { Beneficiary, OutboxItem, ReportedFinding, Visit } from '../../domain/types';
import { validateClinicalField, validateOptionalFindings } from '../../domain/validation';
import type { PersistedSnapshot, PersistedWorkingDraft } from './contracts';

const CLINICAL_FIELDS = [...REQUIRED_FIELD_ORDER, 'symptoms', 'medicinesGiven'] as const;
const SOURCES = ['browser', 'sample', 'typed', 'keypad'];
const FIELD_STATES = ['missing', 'invalid', 'ambiguous', 'needs_confirmation', 'confirmed'];
const FIELD_KEYS = ['value', 'state', 'source', 'evidence', 'version', 'confirmedVersion', 'confirmedAt'];
const VISIT_KEYS = [
  'id', 'revision', 'beneficiaryId', 'visitType', 'ancStage', 'visitDate', 'createdAt', 'savedAt',
  ...CLINICAL_FIELDS, 'notes', 'transcript', 'flags', 'ruleVersion', 'status', 'syncStatus',
  'verificationStatus', 'syncedAt', 'verifiedAt', 'verifiedRevision',
];

function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function oneOf(value: unknown, choices: readonly string[]): boolean {
  return typeof value === 'string' && choices.includes(value);
}

function nonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function evidenceList(value: unknown): value is string[] {
  return Array.isArray(value) && Array.from(value).every(nonemptyString);
}

function instantAtOrAfter(value: unknown, reference: string): value is string {
  return isUTCInstant(value) && Date.parse(value) >= Date.parse(reference);
}

function isBeneficiary(value: unknown): value is Beneficiary {
  return hasKeys(value, ['id', 'name', 'husbandName', 'householdLabel', 'visitType', 'ancStage', 'dueDate'])
    && [value.id, value.name, value.husbandName, value.householdLabel].every(nonemptyString)
    && value.visitType === 'ANC' && [1, 2, 3, 4].includes(value.ancStage as number)
    && isISODate(value.dueDate);
}

function isCandidateValue(name: ClinicalField, value: unknown): boolean {
  if (value === null) return true;
  switch (name) {
    case 'bp':
      return hasKeys(value, ['systolic', 'diastolic'])
        && Number.isFinite(value.systolic) && Number.isFinite(value.diastolic);
    case 'monthsPregnant': return Number.isFinite(value);
    case 'followUpDate': return typeof value === 'string';
    case 'symptoms':
    case 'medicinesGiven': return Array.isArray(value) && Array.from(value).every(nonemptyString);
  }
}

function isValidField(value: unknown, name: ClinicalField, visitDate: string, createdAt: string): boolean {
  const optional = name === 'symptoms' || name === 'medicinesGiven';
  const hasFindings = optional && value !== null && typeof value === 'object' && Object.hasOwn(value, 'findings');
  if (!hasKeys(value, hasFindings ? [...FIELD_KEYS, 'findings'] : FIELD_KEYS)) return false;
  const { state, evidence, version, source, confirmedVersion, confirmedAt, findings } = value;
  if (!oneOf(state, FIELD_STATES) || !nonnegativeInteger(version) || !evidenceList(evidence)
    || (source !== null && !oneOf(source, SOURCES)) || !isCandidateValue(name, value.value)) return false;

  if (hasFindings) {
    if (!Array.isArray(findings) || !Array.from(findings).every((finding) => hasKeys(finding, ['concept', 'status', 'context', 'evidence']))
      || !validateOptionalFindings(name, value.value, findings).valid) return false;
    const summary = summarizeFindings(findings as ReportedFinding[]);
    if (state !== summary.state && !(state === 'confirmed' && summary.state === 'needs_confirmation')) return false;
  }
  if (state === 'missing' && value.value !== null) return false;
  if (state === 'needs_confirmation' || state === 'confirmed') {
    if (version === 0 || source === null || !evidence.length || !validateClinicalField(name, value.value, visitDate).valid) return false;
  }
  if (state === 'confirmed') return confirmedVersion === version && instantAtOrAfter(confirmedAt, createdAt);
  return confirmedVersion === null && confirmedAt === null;
}

function isVisit(value: unknown): value is Visit {
  if (!hasKeys(value, VISIT_KEYS)) return false;
  const { id, revision, beneficiaryId, visitType, ancStage, visitDate, createdAt, notes, transcript, flags, ruleVersion } = value;
  return nonemptyString(id) && revision === 1 && nonemptyString(beneficiaryId) && visitType === 'ANC'
    && [1, 2, 3, 4].includes(ancStage as number) && isISODate(visitDate) && isUTCInstant(createdAt)
    && typeof notes === 'string' && typeof transcript === 'string' && typeof ruleVersion === 'string'
    && Array.isArray(flags) && Array.from(flags).every((flag) => hasKeys(flag, ['code', 'reason', 'evidence'])
      && nonemptyString(flag.code) && nonemptyString(flag.reason) && evidenceList(flag.evidence) && flag.evidence.length > 0)
    && CLINICAL_FIELDS.every((name) => isValidField(value[name], name, visitDate, createdAt));
}

function isWorkingDraft(value: unknown): value is PersistedWorkingDraft {
  if (!hasKeys(value, ['visit', 'transcriptInput', 'submittedTranscript', 'inputMode', 'step', 'updatedAt'])) return false;
  const { visit, transcriptInput, submittedTranscript, inputMode, step, updatedAt } = value;
  return isVisit(visit) && visit.status === 'working' && visit.syncStatus === 'not_queued'
    && visit.verificationStatus === 'not_submitted' && visit.ruleVersion === '' && visit.flags.length === 0
    && visit.savedAt === null && visit.syncedAt === null && visit.verifiedAt === null && visit.verifiedRevision === null
    && typeof transcriptInput === 'string' && typeof submittedTranscript === 'string'
    && oneOf(inputMode, SOURCES) && (step === 'capture' || step === 'review')
    && instantAtOrAfter(updatedAt, visit.createdAt)
    && CLINICAL_FIELDS.every((name) => visit[name].confirmedAt === null || instantAtOrAfter(updatedAt, visit[name].confirmedAt!));
}

function isSavedVisit(value: unknown): value is Visit {
  if (!isVisit(value) || value.status !== 'saved' || !nonemptyString(value.ruleVersion)
    || !instantAtOrAfter(value.savedAt, value.createdAt)) return false;
  const savedAt = value.savedAt;
  if (!CLINICAL_FIELDS.every((name) => {
    const field = value[name];
    if (field.state === 'missing') return !REQUIRED_FIELD_ORDER.some((required) => required === name);
    return field.state === 'confirmed' && field.confirmedAt !== null && instantAtOrAfter(savedAt, field.confirmedAt);
  })) return false;
  const review = evaluateProvisionalReview(value);
  if (reviewKey(value) !== reviewKey(review)) return false;

  const { syncStatus, syncedAt, verificationStatus, verifiedAt, verifiedRevision } = value;
  if (syncStatus !== 'synced') {
    return oneOf(syncStatus, ['queued', 'syncing', 'failed']) && syncedAt === null
      && verificationStatus === 'not_submitted' && verifiedAt === null && verifiedRevision === null;
  }
  if (!instantAtOrAfter(syncedAt, savedAt)) return false;
  if (verificationStatus === 'verified') return verifiedRevision === value.revision && instantAtOrAfter(verifiedAt, syncedAt);
  return verificationStatus === 'pending' && verifiedAt === null && verifiedRevision === null;
}

function isOutboxItem(value: unknown): value is OutboxItem {
  return hasKeys(value, ['visitId', 'revision', 'attempts', 'lastError'])
    && nonemptyString(value.visitId) && value.revision === 1 && nonnegativeInteger(value.attempts)
    && (value.lastError === null || (value.attempts > 0 && nonemptyString(value.lastError)));
}

function reviewKey({ flags, ruleVersion }: Pick<Visit, 'flags' | 'ruleVersion'>): string {
  return JSON.stringify([ruleVersion, flags.map(({ code, reason, evidence }) => [code, reason, evidence])]);
}

/** Normalize only status metadata when comparing committed clinical records. */
export function sameImmutableVisit(left: Visit, right: Visit): boolean {
  const workflow = {
    syncStatus: 'not_queued', syncedAt: null, verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null,
  } as const;
  return left === right || (getRecordFingerprint({ ...left, ...workflow }) === getRecordFingerprint({ ...right, ...workflow })
    && reviewKey(left) === reviewKey(right));
}

function sameSyncedVisit(left: Visit, right: Visit): boolean {
  return sameImmutableVisit(left, right) && left.syncStatus === right.syncStatus && left.syncedAt === right.syncedAt
    && left.verificationStatus === right.verificationStatus && left.verifiedAt === right.verifiedAt
    && left.verifiedRevision === right.verifiedRevision;
}

/** A pending detail stays identifiable on an idempotent verification retry. */
export function getVerificationFingerprint(visit: Visit): string {
  return JSON.stringify([
    getRecordFingerprint({ ...visit, verificationStatus: 'pending', verifiedAt: null, verifiedRevision: null }),
    reviewKey(visit),
  ]);
}

export function isPersistedSnapshot(value: unknown): value is PersistedSnapshot {
  if (!hasKeys(value, ['schemaVersion', 'beneficiaries', 'workingDraft', 'savedVisits', 'outbox', 'remoteVisits', 'consent', 'settings'])) return false;
  const { schemaVersion, beneficiaries, workingDraft, savedVisits, outbox, remoteVisits, consent, settings } = value;
  if (schemaVersion !== 1 || !Array.isArray(beneficiaries) || beneficiaries.length !== 8 || !Array.from(beneficiaries).every(isBeneficiary)
    || (workingDraft !== null && !isWorkingDraft(workingDraft))
    || !Array.isArray(savedVisits) || !Array.from(savedVisits).every(isSavedVisit)
    || !Array.isArray(outbox) || !Array.from(outbox).every(isOutboxItem)
    || !Array.isArray(remoteVisits) || !Array.from(remoteVisits).every(isSavedVisit)
    || !oneOf(consent, ['unknown', 'granted', 'declined']) || !hasKeys(settings, ['simulatedOffline'])
    || typeof settings.simulatedOffline !== 'boolean') return false;

  const patients = new Map(beneficiaries.map((patient: Beneficiary) => [patient.id, patient]));
  const saved = new Map(savedVisits.map((visit: Visit) => [visit.id, visit]));
  const queued = new Map(outbox.map((item: OutboxItem) => [item.visitId, item]));
  const remote = new Map(remoteVisits.map((visit: Visit) => [visit.id, visit]));
  if (patients.size !== beneficiaries.length || saved.size !== savedVisits.length
    || queued.size !== outbox.length || remote.size !== remoteVisits.length || saved.size !== queued.size + remote.size) return false;

  const belongsToPatient = (visit: Visit) => patients.get(visit.beneficiaryId)?.ancStage === visit.ancStage;
  if (workingDraft && (!belongsToPatient(workingDraft.visit) || saved.has(workingDraft.visit.id))) return false;
  for (const visit of saved.values()) {
    if (!belongsToPatient(visit)) return false;
    if (visit.syncStatus === 'synced') {
      const copy = remote.get(visit.id);
      if (!copy || !sameSyncedVisit(visit, copy) || queued.has(visit.id)) return false;
    } else {
      const item = queued.get(visit.id);
      if (!item || item.revision !== visit.revision || remote.has(visit.id)
        || (visit.syncStatus === 'failed') !== (item.lastError !== null)
        || (visit.syncStatus === 'syncing' && item.attempts === 0)) return false;
    }
  }
  return true;
}
