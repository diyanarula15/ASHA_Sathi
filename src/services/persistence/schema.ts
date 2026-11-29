import { getRecordFingerprint } from '../../domain/confirmation';
import { isISODate, isUTCInstant } from '../../domain/date';
import { MEDICINE_CODES, REQUIRED_FIELD_ORDER, SYMPTOMS, type ClinicalField } from '../../domain/engineContracts';
import { summarizeFindings } from '../../domain/findings';
import { followUpTaskId } from '../../domain/followUpPlanner';
import { evaluateProvisionalReview } from '../../domain/rules';
import type {
  Beneficiary, CorrectionDraftMeta, CorrectionField, CorrectionRequest, FieldResolution,
  FollowUpCompletion, FollowUpDraftLink, OutboxItem, PersistedVocabularyState,
  ReportedFinding, RevisionLink, Visit, VocabularyEntry, VocabularyTarget,
} from '../../domain/types';
import { validateClinicalField, validateOptionalFindings } from '../../domain/validation';
import type { PersistedSnapshot, PersistedWorkingDraft } from './contracts';

const CLINICAL_FIELDS = [...REQUIRED_FIELD_ORDER, 'symptoms', 'medicinesGiven'] as const;
const CORRECTION_FIELDS: readonly CorrectionField[] = [...CLINICAL_FIELDS, 'notes'];
const SOURCES = ['browser', 'sample', 'typed', 'keypad'];
const FIELD_STATES = ['missing', 'invalid', 'ambiguous', 'needs_confirmation', 'confirmed'];
const FIELD_KEYS = ['value', 'state', 'source', 'evidence', 'version', 'confirmedVersion', 'confirmedAt'];
const VISIT_KEYS = [
  'id', 'revision', 'beneficiaryId', 'visitType', 'ancStage', 'visitDate', 'createdAt', 'savedAt',
  ...CLINICAL_FIELDS, 'notes', 'transcript', 'flags', 'ruleVersion', 'status', 'syncStatus',
  'verificationStatus', 'syncedAt', 'verifiedAt', 'verifiedRevision',
];

export const LEGACY_SNAPSHOT_KEYS = [
  'schemaVersion', 'beneficiaries', 'workingDraft', 'savedVisits', 'outbox', 'remoteVisits', 'consent', 'settings',
] as const;

export const CANONICAL_SNAPSHOT_KEYS = [
  ...LEGACY_SNAPSHOT_KEYS,
  'revisionHistory', 'revisionLinks', 'correctionRequests', 'followUpCompletions', 'vocabulary',
] as const;

export const MAX_VOCABULARY_ENTRIES_PER_SCOPE = 40;
export const EMPTY_VOCABULARY_STATE: PersistedVocabularyState = Object.freeze({
  version: 0,
  scopes: Object.freeze({}),
});

function hasKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function hasKeySet(value: unknown, allowed: readonly string[], required: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return required.every((key) => Object.hasOwn(value, key))
    && keys.every((key) => allowed.includes(key));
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

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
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
  return nonemptyString(id) && positiveInteger(revision) && nonemptyString(beneficiaryId) && visitType === 'ANC'
    && [1, 2, 3, 4].includes(ancStage as number) && isISODate(visitDate) && isUTCInstant(createdAt)
    && typeof notes === 'string' && typeof transcript === 'string' && typeof ruleVersion === 'string'
    && Array.isArray(flags) && Array.from(flags).every((flag) => hasKeys(flag, ['code', 'reason', 'evidence'])
      && nonemptyString(flag.code) && nonemptyString(flag.reason) && evidenceList(flag.evidence) && flag.evidence.length > 0)
    && CLINICAL_FIELDS.every((name) => isValidField(value[name], name, visitDate, createdAt));
}

function isFieldResolution(value: unknown): value is FieldResolution {
  if (!hasKeys(value, ['field', 'kind', 'explanation', 'resolvedAt'])) return false;
  return oneOf(value.field, CORRECTION_FIELDS)
    && oneOf(value.kind, ['edited', 'confirmed_unchanged', 'kept_unknown'])
    && nonemptyString(value.explanation)
    && isUTCInstant(value.resolvedAt);
}

function isCorrectionDraftMeta(value: unknown): value is CorrectionDraftMeta {
  if (!hasKeys(value, ['requestId', 'targetRevision', 'resolutions'])) return false;
  if (!nonemptyString(value.requestId) || !positiveInteger(value.targetRevision)) return false;
  if (value.resolutions === null || typeof value.resolutions !== 'object' || Array.isArray(value.resolutions)) return false;
  for (const [key, res] of Object.entries(value.resolutions)) {
    if (!oneOf(key, CORRECTION_FIELDS) || !isFieldResolution(res) || res.field !== key) return false;
  }
  return true;
}

function isFollowUpDraftLink(value: unknown): value is FollowUpDraftLink {
  if (!hasKeys(value, ['taskId', 'sourceVisitId', 'sourceRevision', 'dueDate'])) return false;
  return nonemptyString(value.taskId) && nonemptyString(value.sourceVisitId)
    && positiveInteger(value.sourceRevision) && isISODate(value.dueDate);
}

export function isWorkingDraft(value: unknown): value is PersistedWorkingDraft {
  const baseKeys = ['visit', 'transcriptInput', 'submittedTranscript', 'inputMode', 'step', 'updatedAt'];
  const allowedKeys = [...baseKeys, 'correction', 'followUpTask'];
  if (!hasKeySet(value, allowedKeys, baseKeys)) return false;
  const { visit, transcriptInput, submittedTranscript, inputMode, step, updatedAt, correction, followUpTask } = value;
  if (correction !== undefined && followUpTask !== undefined) return false;
  if (correction !== undefined && !isCorrectionDraftMeta(correction)) return false;
  if (followUpTask !== undefined && !isFollowUpDraftLink(followUpTask)) return false;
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
    && nonemptyString(value.visitId) && positiveInteger(value.revision) && nonnegativeInteger(value.attempts)
    && (value.lastError === null || (value.attempts > 0 && nonemptyString(value.lastError)));
}

function isCorrectionRequest(value: unknown): value is CorrectionRequest {
  if (!hasKeys(value, [
    'id', 'visitId', 'targetRevision', 'targetFingerprint', 'fields', 'reason',
    'createdAt', 'deliveredToLocal', 'deliveredAt', 'status', 'replacementRevision',
  ])) return false;
  if (!nonemptyString(value.id) || !nonemptyString(value.visitId) || !positiveInteger(value.targetRevision)
    || !nonemptyString(value.targetFingerprint) || !nonemptyString(value.reason) || !isUTCInstant(value.createdAt)
    || typeof value.deliveredToLocal !== 'boolean') return false;
  if (!Array.isArray(value.fields) || value.fields.length === 0
    || value.fields.some((f) => !oneOf(f, CORRECTION_FIELDS))
    || new Set(value.fields).size !== value.fields.length) return false;
  if (value.deliveredToLocal) {
    if (!instantAtOrAfter(value.deliveredAt, value.createdAt)) return false;
  } else if (value.deliveredAt !== null) return false;
  if (!oneOf(value.status, ['requested', 'resubmitted_locally', 'resolved_after_sync'])) return false;
  if (value.status === 'requested') return value.replacementRevision === null;
  return positiveInteger(value.replacementRevision) && value.replacementRevision > value.targetRevision;
}

function isRevisionLink(value: unknown): value is RevisionLink {
  if (!hasKeys(value, ['visitId', 'revision', 'previousRevision', 'correctionRequestId', 'revisedAt', 'resolutions'])) return false;
  return nonemptyString(value.visitId) && positiveInteger(value.revision) && positiveInteger(value.previousRevision)
    && value.revision === value.previousRevision + 1 && nonemptyString(value.correctionRequestId)
    && isUTCInstant(value.revisedAt) && Array.isArray(value.resolutions) && value.resolutions.length > 0
    && value.resolutions.every(isFieldResolution);
}

function isFollowUpCompletion(value: unknown): value is FollowUpCompletion {
  if (!hasKeys(value, ['taskId', 'sourceVisitId', 'sourceRevisionAtCompletion', 'dueDateAtCompletion', 'completedByVisitId', 'completedAt'])) {
    return false;
  }
  return nonemptyString(value.taskId) && nonemptyString(value.sourceVisitId)
    && positiveInteger(value.sourceRevisionAtCompletion) && isISODate(value.dueDateAtCompletion)
    && nonemptyString(value.completedByVisitId) && value.sourceVisitId !== value.completedByVisitId
    && isUTCInstant(value.completedAt);
}

function isVocabularyTarget(value: unknown): value is VocabularyTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('kind' in value)) return false;
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case 'symptom':
      return hasKeys(value, ['kind', 'code']) && oneOf(record.code, SYMPTOMS);
    case 'medicine':
      return hasKeys(value, ['kind', 'code']) && oneOf(record.code, MEDICINE_CODES);
    case 'beneficiary':
      return hasKeys(value, ['kind', 'beneficiaryId']) && nonemptyString(record.beneficiaryId);
    case 'hint':
      return hasKeys(value, ['kind', 'term']) && nonemptyString(record.term);
    default:
      return false;
  }
}

function isVocabularyEntry(value: unknown): value is VocabularyEntry {
  if (!hasKeys(value, ['id', 'alias', 'normalizedAlias', 'target', 'enabled', 'createdAt', 'updatedAt'])) return false;
  return nonemptyString(value.id) && nonemptyString(value.alias) && nonemptyString(value.normalizedAlias)
    && isVocabularyTarget(value.target) && typeof value.enabled === 'boolean'
    && isUTCInstant(value.createdAt) && instantAtOrAfter(value.updatedAt, value.createdAt);
}

function isVocabularyState(value: unknown): value is PersistedVocabularyState {
  if (!hasKeys(value, ['version', 'scopes'])) return false;
  if (!nonnegativeInteger(value.version) || value.scopes === null || typeof value.scopes !== 'object' || Array.isArray(value.scopes)) {
    return false;
  }
  for (const [scopeId, list] of Object.entries(value.scopes)) {
    if (!nonemptyString(scopeId) || !Array.isArray(list) || list.length > MAX_VOCABULARY_ENTRIES_PER_SCOPE) return false;
    const seenIds = new Set<string>();
    for (const entry of list) {
      if (!isVocabularyEntry(entry) || seenIds.has(entry.id)) return false;
      seenIds.add(entry.id);
    }
  }
  return true;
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

export function sameEncounterIdentity(left: Visit, right: Visit): boolean {
  return left.id === right.id && left.beneficiaryId === right.beneficiaryId && left.visitType === right.visitType
    && left.ancStage === right.ancStage && left.visitDate === right.visitDate && left.createdAt === right.createdAt;
}

export function sameSyncedVisit(left: Visit, right: Visit): boolean {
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

export function isLegacyPersistedSnapshotV1(value: unknown): value is PersistedSnapshot {
  if (!hasKeys(value, LEGACY_SNAPSHOT_KEYS)) return false;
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
  if (workingDraft && (!belongsToPatient(workingDraft.visit) || saved.has(workingDraft.visit.id)
    || workingDraft.correction !== undefined)) return false;
  for (const visit of saved.values()) {
    if (!belongsToPatient(visit) || visit.revision !== 1) return false;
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

export function isCanonicalPersistedSnapshot(value: unknown): value is Required<PersistedSnapshot> {
  if (!hasKeys(value, CANONICAL_SNAPSHOT_KEYS)) return false;
  const {
    schemaVersion, beneficiaries, workingDraft, savedVisits, outbox, remoteVisits, consent, settings,
    revisionHistory, revisionLinks, correctionRequests, followUpCompletions, vocabulary,
  } = value;
  if (schemaVersion !== 1 || !Array.isArray(beneficiaries) || beneficiaries.length !== 8 || !Array.from(beneficiaries).every(isBeneficiary)
    || (workingDraft !== null && !isWorkingDraft(workingDraft))
    || !Array.isArray(savedVisits) || !Array.from(savedVisits).every(isSavedVisit)
    || !Array.isArray(outbox) || !Array.from(outbox).every(isOutboxItem)
    || !Array.isArray(remoteVisits) || !Array.from(remoteVisits).every(isSavedVisit)
    || !oneOf(consent, ['unknown', 'granted', 'declined']) || !hasKeys(settings, ['simulatedOffline'])
    || typeof settings.simulatedOffline !== 'boolean'
    || !Array.isArray(revisionHistory) || !Array.from(revisionHistory).every(isSavedVisit)
    || !Array.isArray(revisionLinks) || !Array.from(revisionLinks).every(isRevisionLink)
    || !Array.isArray(correctionRequests) || !Array.from(correctionRequests).every(isCorrectionRequest)
    || !Array.isArray(followUpCompletions) || !Array.from(followUpCompletions).every(isFollowUpCompletion)
    || !isVocabularyState(vocabulary)) return false;

  const patients = new Map(beneficiaries.map((patient: Beneficiary) => [patient.id, patient]));
  const saved = new Map(savedVisits.map((visit: Visit) => [visit.id, visit]));
  const queued = new Map(outbox.map((item: OutboxItem) => [item.visitId, item]));
  const remote = new Map(remoteVisits.map((visit: Visit) => [visit.id, visit]));
  if (patients.size !== beneficiaries.length || saved.size !== savedVisits.length
    || queued.size !== outbox.length || remote.size !== remoteVisits.length) return false;

  const belongsToPatient = (visit: Visit) => patients.get(visit.beneficiaryId)?.ancStage === visit.ancStage;

  // Validate revisionHistory uniqueness and lineage
  const historyKeys = new Set<string>();
  const historyMap = new Map<string, Visit>();
  for (const archived of revisionHistory) {
    const key = `${archived.id}:${archived.revision}`;
    if (historyKeys.has(key)) return false;
    historyKeys.add(key);
    historyMap.set(key, archived);
    const current = saved.get(archived.id);
    if (!current || archived.revision >= current.revision || !sameEncounterIdentity(current, archived)) return false;
  }

  // Validate correctionRequests invariants
  const requestIds = new Set<string>();
  const requestById = new Map<string, CorrectionRequest>();
  const openByVisit = new Map<string, CorrectionRequest>();
  for (const req of correctionRequests) {
    if (requestIds.has(req.id)) return false;
    requestIds.add(req.id);
    requestById.set(req.id, req);
    if (req.status !== 'resolved_after_sync') {
      if (openByVisit.has(req.visitId)) return false;
      openByVisit.set(req.visitId, req);
    }
    const current = saved.get(req.visitId);
    const rem = remote.get(req.visitId);
    if (!current || !rem) return false;
    if (req.status !== 'resolved_after_sync' && (rem.verificationStatus === 'verified' || current.verificationStatus === 'verified')) {
      return false;
    }
    if (req.status === 'requested') {
      if (rem.revision !== req.targetRevision || current.revision !== req.targetRevision
        || getVerificationFingerprint(rem) !== req.targetFingerprint) return false;
    } else if (req.status === 'resubmitted_locally') {
      if (rem.revision !== req.targetRevision || current.revision !== req.replacementRevision
        || getVerificationFingerprint(rem) !== req.targetFingerprint) return false;
    } else if (req.status === 'resolved_after_sync') {
      if (rem.revision < (req.replacementRevision ?? 0) || current.revision < (req.replacementRevision ?? 0)) return false;
    }
  }

  // Validate revisionLinks
  const seenLinkRevs = new Set<string>();
  const seenLinkRequests = new Set<string>();
  for (const link of revisionLinks) {
    const req = requestById.get(link.correctionRequestId);
    if (!req || req.visitId !== link.visitId || req.targetRevision !== link.previousRevision
      || (req.replacementRevision !== null && req.replacementRevision !== link.revision)
      || req.status === 'requested') return false;
    const revKey = `${link.visitId}:${link.revision}`;
    if (seenLinkRevs.has(revKey) || seenLinkRequests.has(link.correctionRequestId)) return false;
    seenLinkRevs.add(revKey);
    seenLinkRequests.add(link.correctionRequestId);
    if (!historyMap.has(`${link.visitId}:${link.previousRevision}`)) return false;
    const existsAtRev = saved.get(link.visitId)?.revision === link.revision || historyMap.has(revKey);
    if (!existsAtRev) return false;
  }

  // Ensure intermediate revisions exist in revisionHistory when revision > 1
  for (const visit of saved.values()) {
    for (let r = 1; r < visit.revision; r += 1) {
      if (!historyMap.has(`${visit.id}:${r}`)) return false;
    }
  }

  // Validate local/remote/outbox projection consistency
  for (const copy of remote.values()) {
    const local = saved.get(copy.id);
    if (!local || local.revision < copy.revision || !sameEncounterIdentity(local, copy)) return false;
    if (copy.revision < local.revision) {
      const archived = historyMap.get(`${copy.id}:${copy.revision}`);
      if (!archived || !sameImmutableVisit(copy, archived)) return false;
    }
  }
  for (const visit of saved.values()) {
    if (!belongsToPatient(visit)) return false;
    if (visit.syncStatus === 'synced') {
      const copy = remote.get(visit.id);
      if (!copy || copy.revision !== visit.revision || !sameSyncedVisit(visit, copy) || queued.has(visit.id)) return false;
    } else {
      const item = queued.get(visit.id);
      if (!item || item.revision !== visit.revision
        || (visit.syncStatus === 'failed') !== (item.lastError !== null)
        || (visit.syncStatus === 'syncing' && item.attempts === 0)) return false;
      const copy = remote.get(visit.id);
      if (visit.revision === 1) {
        if (copy) return false;
      } else if (copy) {
        const openReq = openByVisit.get(visit.id);
        if (!openReq || openReq.status !== 'resubmitted_locally'
          || openReq.targetRevision !== copy.revision || openReq.replacementRevision !== visit.revision) return false;
      }
    }
  }

  // Validate workingDraft
  if (workingDraft) {
    if (!belongsToPatient(workingDraft.visit)) return false;
    if (workingDraft.correction) {
      const existing = saved.get(workingDraft.visit.id);
      const openReq = openByVisit.get(workingDraft.visit.id);
      if (!existing || existing.revision !== workingDraft.correction.targetRevision
        || workingDraft.visit.revision !== existing.revision + 1
        || !sameEncounterIdentity(existing, workingDraft.visit)
        || !openReq || openReq.id !== workingDraft.correction.requestId
        || openReq.status !== 'requested' || !openReq.deliveredToLocal) return false;
    } else if (saved.has(workingDraft.visit.id) || workingDraft.visit.revision !== 1) {
      return false;
    }
    if (workingDraft.followUpTask) {
      const link = workingDraft.followUpTask;
      const source = saved.get(link.sourceVisitId);
      if (!source || source.id === workingDraft.visit.id || source.beneficiaryId !== workingDraft.visit.beneficiaryId) {
        return false;
      }
    }
  }

  // Validate followUpCompletions
  const completionTasks = new Set<string>();
  const completionSources = new Set<string>();
  for (const comp of followUpCompletions) {
    if (comp.taskId !== followUpTaskId(comp.sourceVisitId)) return false;
    if (completionTasks.has(comp.taskId) || completionSources.has(comp.sourceVisitId)) return false;
    completionTasks.add(comp.taskId);
    completionSources.add(comp.sourceVisitId);
    const src = saved.get(comp.sourceVisitId);
    const by = saved.get(comp.completedByVisitId);
    if (!src || !by || src.beneficiaryId !== by.beneficiaryId) return false;
    if (comp.sourceRevisionAtCompletion > src.revision) return false;
    const targetRevVisit = src.revision === comp.sourceRevisionAtCompletion
      ? src
      : historyMap.get(`${comp.sourceVisitId}:${comp.sourceRevisionAtCompletion}`);
    if (!targetRevVisit) return false;
  }

  // Validate vocabulary beneficiary targets reference known patients
  for (const entries of Object.values(vocabulary.scopes)) {
    for (const entry of entries) {
      if (entry.target.kind === 'beneficiary' && !patients.has(entry.target.beneficiaryId)) return false;
    }
  }

  return true;
}

export function migrateLegacySnapshotToCanonical(snapshot: PersistedSnapshot): Required<PersistedSnapshot> {
  return {
    schemaVersion: 1,
    beneficiaries: snapshot.beneficiaries,
    workingDraft: snapshot.workingDraft,
    savedVisits: snapshot.savedVisits,
    outbox: snapshot.outbox,
    remoteVisits: snapshot.remoteVisits,
    consent: snapshot.consent,
    settings: snapshot.settings,
    revisionHistory: snapshot.revisionHistory ?? [],
    revisionLinks: snapshot.revisionLinks ?? [],
    correctionRequests: snapshot.correctionRequests ?? [],
    followUpCompletions: snapshot.followUpCompletions ?? [],
    vocabulary: snapshot.vocabulary ?? EMPTY_VOCABULARY_STATE,
  };
}

export function isPersistedSnapshot(value: unknown): value is PersistedSnapshot {
  return isCanonicalPersistedSnapshot(value) || isLegacyPersistedSnapshotV1(value);
}
