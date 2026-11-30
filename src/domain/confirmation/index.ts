import type { Clock } from '../clock';
import { isISODate, isUTCInstant } from '../date';
import {
  REQUIRED_FIELD_ORDER,
  type ActiveParseRequest,
  type ClinicalField,
  type ClinicalValues,
  type DraftIdentity,
  type ParseOrigin,
  type ParseRejectionCode,
  type ParseResult,
  type RequiredField,
  type TargetedParseOrigin,
  type TargetedParseResult,
} from '../engineContracts';
import { normalizeText } from '../language/normalize';
import type { Field, Source, Visit } from '../types';
import { validateClinicalField, validateOptionalFindings } from '../validation';
import { mergeFindings, summarizeFindings } from '../findings';
import type { ReportedFinding } from '../types';
import type { FindingResolution, OptionalClarification, OptionalField } from '../engineContracts';

const CLINICAL_FIELDS: readonly ClinicalField[] = [...REQUIRED_FIELD_ORDER, 'symptoms', 'medicinesGiven'];
const OPTIONAL_FIELDS = ['symptoms', 'medicinesGiven'] as const;
const SOURCES: readonly Source[] = ['browser', 'sample', 'typed', 'keypad'];

export type OptionalFindingResolutionRequest = Readonly<{
  draftId: string;
  beneficiaryId: string;
  sessionId: string;
  field: OptionalField;
  fieldVersion: number;
  concept: string;
  resolution: FindingResolution;
  source: Source;
  evidence: string;
}>;

export type OptionalFindingResolutionOutcome = {
  state: EngineState;
  outcome: 'applied' | 'rejected';
  reason?: string;
};

export type RecordStatusSummary = {
  missingRequired: RequiredField[];
  invalidRequired: RequiredField[];
  ambiguousRequired: RequiredField[];
  unconfirmedRequired: RequiredField[];
  invalidOptional: OptionalField[];
  confirmedOptional: { field: OptionalField; findings: ReportedFinding[] }[];
  optionalClarifications: OptionalClarification[];
};

export type ConfirmationPrompt = Readonly<{
  draftId: string;
  beneficiaryId: string;
  sessionId: string;
  promptId: string;
  field: RequiredField;
  version: number;
  valueKey: string;
}>;

export type ConfirmationEvent = ConfirmationPrompt & { response: string };
export type ConfirmationReceipt = ConfirmationPrompt & { confirmedAt: string };
export type FinalReviewInput = { identity: boolean; record: boolean; optional: boolean; notes: boolean };
export type FinalReviewAcknowledgement = Readonly<FinalReviewInput & {
  draftId: string;
  beneficiaryId: string;
  sessionId: string;
  recordKey: string;
  acknowledgedAt: string;
}>;

export type EngineState = Readonly<{
  visit: Visit;
  identity: DraftIdentity;
  sessionId: string;
  promptSequence: number;
  activePrompt: ConfirmationPrompt | null;
  confirmationReceipts: Partial<Record<RequiredField, ConfirmationReceipt>>;
  acknowledgement: FinalReviewAcknowledgement | null;
  /** Monotonic per engine; feeds parse request IDs so a newer request supersedes older ones. */
  requestSequence: number;
  /** The single parse request whose result may still be applied. Null after cancel or consumption. */
  activeParseRequest: ActiveParseRequest | null;
}>;

export type ParseApplyOutcome = {
  state: EngineState;
  outcome: 'applied' | 'rejected';
  reason?: ParseRejectionCode;
};

export type SaveRejectionCode =
  | 'IDENTITY_MISMATCH' | 'INVALID_DRAFT' | 'REQUIRED_FIELD_MISSING'
  | 'REQUIRED_FIELD_INVALID' | 'REQUIRED_FIELD_AMBIGUOUS' | 'REQUIRED_FIELD_UNCONFIRMED'
  | 'CONFIRMATION_MISMATCH' | 'OPTIONAL_FIELD_UNRESOLVED' | 'OPTIONAL_FIELD_INVALID' | 'OPTIONAL_FIELD_UNCONFIRMED'
  | 'FINAL_IDENTITY_ACK_REQUIRED' | 'FINAL_RECORD_ACK_REQUIRED' | 'OPTIONAL_ACK_REQUIRED'
  | 'NOTES_ACK_REQUIRED' | 'FINAL_ACK_STALE';

export type SaveRejection = { code: SaveRejectionCode; field?: ClinicalField; message: string };
export type SaveEligibility = { eligible: boolean; reasons: SaveRejection[] };

/** Validated working data only. Persistence and completed-visit state are deliberately absent. */
export type FinalizationCandidate = Readonly<{
  visit: Visit;
  identity: DraftIdentity;
  sessionId: string;
  confirmationReceipts: Record<RequiredField, ConfirmationReceipt>;
  acknowledgement: FinalReviewAcknowledgement;
}>;

/** Clone first, then recursively freeze, so a caller's object never becomes our mutable alias. */
export function freezeClone<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => freezeClone(item))) as T;
  }
  if (value !== null && typeof value === 'object') {
    const cloned = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, freezeClone(item)]));
    return Object.freeze(cloned) as T;
  }
  return value;
}

/** Stable serialization also distinguishes non-finite numbers instead of JSON's null coercion. */
function keyOf(value: unknown): string {
  if (typeof value === 'number' && !Number.isFinite(value)) return `number:${String(value)}`;
  if (Array.isArray(value)) return `[${value.map(keyOf).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${keyOf(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function identityOf(visit: Visit): DraftIdentity {
  const { id, beneficiaryId, visitType, ancStage, revision, visitDate } = visit;
  return { id, beneficiaryId, visitType, ancStage, revision, visitDate };
}

function fieldValueKey(field: ClinicalField, value: Field<unknown>): string {
  return keyOf([field, value.value, value.source, value.evidence, value.findings]);
}

function isOptionalField(field: ClinicalField): field is OptionalField {
  return field === 'symptoms' || field === 'medicinesGiven';
}

/** An optional field carrying findings must have findings that validate against its value. */
function optionalFindingsInvalid(field: OptionalField, value: Field<unknown>): boolean {
  return value.findings !== undefined && !validateOptionalFindings(field, value.value, value.findings).valid;
}

const GENERAL_ABSENCE_SENTINEL: Record<OptionalField, string> = {
  symptoms: 'all_symptoms_absent',
  medicinesGiven: 'all_medicines_absent',
};

/**
 * Findings are authoritative for optional fields with findings. The stored state is checked
 * against the state derived from them: a derived 'ambiguous' blocks as unresolved, and a stored
 * state that disagrees (other than stored 'confirmed' over derived 'needs_confirmation', which
 * the acknowledgment check still verifies) is invalid. Returns null when the field is consistent.
 */
function optionalFindingsIssue(field: OptionalField, value: Field<unknown>): 'INVALID' | 'AMBIGUOUS' | null {
  if (value.findings === undefined) return null;
  if (!validateOptionalFindings(field, value.value, value.findings).valid) return 'INVALID';
  const derived = summarizeFindings(value.findings).state;
  if (derived === 'ambiguous') return 'AMBIGUOUS';
  if (value.state !== derived && !(value.state === 'confirmed' && derived === 'needs_confirmation')) return 'INVALID';
  return null;
}

/** Derived rule flags are recomputed after validation and never trusted as source facts. */
export function getRecordFingerprint(visit: Visit): string {
  const sourceRecord = Object.fromEntries(Object.entries(visit).filter(([key]) => key !== 'flags' && key !== 'ruleVersion'));
  return keyOf(sourceRecord);
}

function validIdentity(identity: DraftIdentity): boolean {
  return typeof identity.id === 'string' && identity.id.trim().length > 0
    && typeof identity.beneficiaryId === 'string' && identity.beneficiaryId.trim().length > 0
    && identity.visitType === 'ANC' && Number.isSafeInteger(identity.revision) && identity.revision >= 1
    && [1, 2, 3, 4].includes(identity.ancStage) && isISODate(identity.visitDate);
}

function validWorkingVisit(visit: Visit): boolean {
  return validIdentity(identityOf(visit)) && isUTCInstant(visit.createdAt)
    && visit.status === 'working' && visit.savedAt === null
    && visit.syncStatus === 'not_queued' && visit.verificationStatus === 'not_submitted'
    && visit.syncedAt === null && visit.verifiedAt === null && visit.verifiedRevision === null;
}

function validMetadata(field: Field<unknown>): boolean {
  return Number.isSafeInteger(field.version) && field.version >= 1
    && field.source !== null && SOURCES.includes(field.source)
    && Array.isArray(field.evidence) && field.evidence.length > 0
    && Array.from(field.evidence).every((text) => typeof text === 'string' && text.trim().length > 0);
}

function currentContextMatches(state: EngineState): boolean {
  return validIdentity(state.identity) && keyOf(identityOf(state.visit)) === keyOf(state.identity)
    && typeof state.sessionId === 'string' && state.sessionId.trim().length > 0;
}

function isPresentCandidate(state: EngineState, field: RequiredField): boolean {
  const value = state.visit[field];
  return (value.state === 'needs_confirmation' || value.state === 'confirmed')
    && value.value !== null && validMetadata(value)
    && validateClinicalField(field, value.value, state.visit.visitDate).valid;
}

/** Builds a working draft for the next revision, carrying forward previously confirmed values without forging new measurements. */
export function createCorrectionWorkingVisit(
  source: Visit,
  requestedFields: readonly ClinicalField[],
): Visit {
  const invalidateRequested = <T>(name: ClinicalField, field: Field<T>): Field<T> => {
    if (!requestedFields.includes(name) || field.state !== 'confirmed') return freezeClone(field);
    return freezeClone({ ...field, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null });
  };
  return freezeClone({
    ...source,
    revision: source.revision + 1,
    savedAt: null,
    bp: invalidateRequested('bp', source.bp),
    monthsPregnant: invalidateRequested('monthsPregnant', source.monthsPregnant),
    followUpDate: invalidateRequested('followUpDate', source.followUpDate),
    symptoms: invalidateRequested('symptoms', source.symptoms),
    medicinesGiven: invalidateRequested('medicinesGiven', source.medicinesGiven),
    flags: [],
    ruleVersion: '',
    status: 'working',
    syncStatus: 'not_queued',
    verificationStatus: 'not_submitted',
    syncedAt: null,
    verifiedAt: null,
    verifiedRevision: null,
  });
}

export function initializeEngine(draft: Visit, sessionId: string): EngineState {
  if (!validWorkingVisit(draft) || !sessionId.trim()) {
    throw new TypeError('A selected working ANC draft and non-empty session ID are required.');
  }
  const visit = freezeClone(draft);
  const confirmationReceipts: Partial<Record<RequiredField, ConfirmationReceipt>> = {};
  if (visit.revision > 1) {
    for (const field of REQUIRED_FIELD_ORDER) {
      const val = visit[field];
      if (val.state === 'confirmed' && val.confirmedVersion === val.version
        && isUTCInstant(val.confirmedAt) && Date.parse(val.confirmedAt) >= Date.parse(visit.createdAt)
        && val.value !== null && validMetadata(val) && validateClinicalField(field, val.value, visit.visitDate).valid) {
        confirmationReceipts[field] = {
          draftId: visit.id,
          beneficiaryId: visit.beneficiaryId,
          sessionId,
          promptId: `${sessionId}:carry:${field}`,
          field,
          version: val.version,
          valueKey: fieldValueKey(field, val),
          confirmedAt: val.confirmedAt,
        };
      }
    }
  }
  return freezeClone({
    visit,
    identity: identityOf(visit),
    sessionId,
    promptSequence: 0,
    activePrompt: null,
    confirmationReceipts,
    acknowledgement: null,
    requestSequence: 0,
    activeParseRequest: null,
  });
}

function candidateState<K extends ClinicalField>(state: EngineState, field: K, candidate: Field<ClinicalValues[K]>): Field<ClinicalValues[K]> {
  const previous = state.visit[field];
  if (!Number.isSafeInteger(previous.version) || previous.version < 0) {
    throw new TypeError('Cannot edit a field with an invalid version.');
  }
  if (isOptionalField(field) && candidate.findings !== undefined) {
    // Findings are authoritative: the claimed state is ignored and re-derived from them.
    const findings = freezeClone(candidate.findings);
    const valid = validateOptionalFindings(field, candidate.value, findings).valid;
    const summary = valid ? summarizeFindings(findings) : null;
    return {
      value: summary ? summary.value as Field<ClinicalValues[K]>['value'] : candidate.value,
      state: summary ? summary.state : 'invalid',
      source: candidate.source,
      evidence: candidate.evidence,
      findings,
      version: previous.version + 1,
      confirmedVersion: null,
      confirmedAt: null,
    };
  }
  let nextState = candidate.state;
  if (candidate.value === null) {
    nextState = candidate.state === 'ambiguous' || candidate.state === 'invalid' ? candidate.state : 'missing';
  } else if (!validateClinicalField(field, candidate.value, state.visit.visitDate).valid) {
    nextState = 'invalid';
  } else if (candidate.state !== 'ambiguous' && candidate.state !== 'invalid') {
    nextState = 'needs_confirmation';
  }
  return {
    value: candidate.value,
    state: nextState,
    source: candidate.source,
    evidence: candidate.evidence,
    version: previous.version + 1,
    confirmedVersion: null,
    confirmedAt: null,
  };
}

/** Every explicit edit versions this field and invalidates only its own confirmation. */
export function replaceFieldCandidate<K extends ClinicalField>(
  state: EngineState,
  field: K,
  candidate: Field<ClinicalValues[K]>,
): EngineState {
  const next = candidateState(state, field, candidate);
  const receipts = { ...state.confirmationReceipts };
  if (REQUIRED_FIELD_ORDER.includes(field as RequiredField)) delete receipts[field as RequiredField];
  return freezeClone({
    ...state,
    visit: { ...state.visit, [field]: next, flags: [], ruleVersion: '' },
    confirmationReceipts: receipts,
    activePrompt: state.activePrompt?.field === field ? null : state.activePrompt,
    acknowledgement: null,
    // A full transcript captured before this edit may no longer replace the
    // record. Targeted requests retain their existing version-stale rejection.
    activeParseRequest: state.activeParseRequest?.kind === 'full' ? null : state.activeParseRequest,
  });
}

function applyFullCandidates(state: EngineState, result: ParseResult): EngineState {
  let next = state;
  for (const field of CLINICAL_FIELDS) {
    const current = next.visit[field];
    const candidate = result.fields[field];
    const compatibleState = current.state === candidate.state
      || (current.state === 'confirmed' && candidate.state === 'needs_confirmation');
    if (!compatibleState || fieldValueKey(field, current) !== fieldValueKey(field, candidate)) {
      next = replaceFieldCandidate(next, field, candidate);
    }
  }
  return updateNotes(next, result.notes, result.transcript);
}

/**
 * Starts a full parse request. A newer request in the same session supersedes any older one.
 * Request IDs are deterministic, so callers MUST give every engine a fresh, unique session ID
 * (Phase 3: one UUID per capture session); reusing a session ID on a re-created engine for the
 * same draft would let an old in-flight result match.
 */
export function beginParseRequest(state: EngineState): { state: EngineState; origin: ParseOrigin } {
  const sequence = state.requestSequence + 1;
  const origin: ParseOrigin = Object.freeze({
    draftId: state.visit.id,
    beneficiaryId: state.visit.beneficiaryId,
    sessionId: state.sessionId,
    requestId: `${state.sessionId}:parse:${sequence}`,
  });
  return {
    state: freezeClone({ ...state, requestSequence: sequence, activeParseRequest: { kind: 'full', origin } }),
    origin,
  };
}

/** Starts a targeted correction bound to one field and that field's current version. */
export function beginTargetedParseRequest<K extends ClinicalField>(
  state: EngineState,
  field: K,
): { state: EngineState; origin: TargetedParseOrigin<K> } {
  const sequence = state.requestSequence + 1;
  const origin: TargetedParseOrigin<K> = Object.freeze({
    draftId: state.visit.id,
    beneficiaryId: state.visit.beneficiaryId,
    sessionId: state.sessionId,
    requestId: `${state.sessionId}:parse:${sequence}`,
    field,
    fieldVersion: state.visit[field].version,
  });
  return {
    state: freezeClone({ ...state, requestSequence: sequence, activeParseRequest: { kind: 'targeted', origin } }),
    origin,
  };
}

/** Cancels the active request so any result still in flight is rejected. */
export function cancelParseRequest(state: EngineState): EngineState {
  if (state.activeParseRequest === null) return state;
  return freezeClone({ ...state, activeParseRequest: null });
}

/** Returns the rejection code, or null when the origin is bound to the active request of this kind. */
function bindingRejection(state: EngineState, origin: ParseOrigin | undefined, kind: ActiveParseRequest['kind']): ParseRejectionCode | null {
  if (!origin || typeof origin !== 'object') return 'ORIGIN_MISSING';
  if (!currentContextMatches(state) || !validWorkingVisit(state.visit)) return 'INVALID_ENGINE_STATE';
  if (origin.draftId !== state.visit.id || origin.draftId !== state.identity.id) return 'DRAFT_MISMATCH';
  if (origin.beneficiaryId !== state.visit.beneficiaryId) return 'BENEFICIARY_MISMATCH';
  if (origin.sessionId !== state.sessionId) return 'SESSION_MISMATCH';
  const active = state.activeParseRequest;
  if (!active) return 'NO_ACTIVE_REQUEST';
  if (origin.requestId !== active.origin.requestId) return 'REQUEST_SUPERSEDED';
  const originKind = (origin as Partial<TargetedParseOrigin>).field === undefined ? 'full' : 'targeted';
  if (active.kind !== kind || originKind !== kind) return 'REQUEST_KIND_MISMATCH';
  return null;
}

/** Applies a full parse result only when it is bound to the exact active request; otherwise returns the same state. */
export function tryApplyParseResult(state: EngineState, result: ParseResult): ParseApplyOutcome {
  const rejection = bindingRejection(state, result.origin, 'full');
  if (rejection) return { state, outcome: 'rejected', reason: rejection };
  return {
    state: freezeClone({ ...applyFullCandidates(state, result), activeParseRequest: null }),
    outcome: 'applied',
  };
}

/** Applies a targeted correction only when bound to the active request, field and current field version. */
export function tryApplyTargetedParseResult<K extends ClinicalField>(
  state: EngineState,
  result: TargetedParseResult<K>,
): ParseApplyOutcome {
  const origin = result.origin;
  const rejection = bindingRejection(state, origin, 'targeted');
  if (rejection) return { state, outcome: 'rejected', reason: rejection };
  const active = state.activeParseRequest;
  if (!origin || !active || active.kind !== 'targeted') return { state, outcome: 'rejected', reason: 'REQUEST_KIND_MISMATCH' };
  const field = result.field;
  if (!CLINICAL_FIELDS.includes(field) || origin.field !== field || active.origin.field !== field) {
    return { state, outcome: 'rejected', reason: 'TARGET_FIELD_MISMATCH' };
  }
  if (origin.fieldVersion !== active.origin.fieldVersion || origin.fieldVersion !== state.visit[field].version) {
    return { state, outcome: 'rejected', reason: 'TARGET_VERSION_STALE' };
  }
  const next = replaceFieldCandidate(state, field, mergeOptionalTargetCandidate(state, field, result.candidate));
  const appliedState = next.visit[field].state;
  const actionable = appliedState !== 'invalid' && (
    result.candidate.state === 'needs_confirmation'
    || result.candidate.state === 'ambiguous'
    || (isOptionalField(field) && result.candidate.state === 'missing')
  );
  const notes = actionable ? [next.visit.notes, result.notes].filter(Boolean).join('\n') : next.visit.notes;
  const transcript = actionable ? [next.visit.transcript, result.transcript].filter(Boolean).join('\n') : next.visit.transcript;
  return {
    state: freezeClone({ ...updateNotes(next, notes, transcript), activeParseRequest: null }),
    outcome: 'applied',
  };
}

/**
 * A targeted answer for an optional field adds to earlier findings instead of replacing them (S06).
 * Only when both the current field and the answer carry findings; otherwise the answer is unchanged.
 * A contradiction on one concept merges to 'ambiguous' through mergeFindings.
 */
function mergeOptionalTargetCandidate<K extends ClinicalField>(
  state: EngineState,
  field: K,
  candidate: Field<ClinicalValues[K]>,
): Field<ClinicalValues[K]> {
  if (!isOptionalField(field)) return candidate;
  const current = state.visit[field] as Field<ClinicalValues[K]>;
  const sentinel = GENERAL_ABSENCE_SENTINEL[field];
  // An answer that reports nothing about this field must not erase findings already reported.
  if (current.findings?.length && !candidate.findings?.length) return { ...current, confirmedVersion: null, confirmedAt: null };
  if (!current.findings?.length || !candidate.findings?.length) return candidate;
  const candidateSentinelAbsent = candidate.findings.every(({ concept, status }) => concept === sentinel && status === 'absent');
  if (candidateSentinelAbsent) {
    // Explicit "कोई लक्षण नहीं" / "कोई दवा नहीं दी" replaces prior present/absent optional findings.
    return candidate;
  }
  const candidateHasSpecific = candidate.findings.some(({ concept }) => concept !== sentinel);
  const filteredCurrent = candidateHasSpecific
    ? current.findings.filter(({ concept, status }) => !(concept === sentinel && status === 'absent'))
    : current.findings;
  const findings = mergeFindings([...filteredCurrent, ...candidate.findings]);
  const summary = summarizeFindings(findings);
  return {
    value: summary.value as Field<ClinicalValues[K]>['value'],
    state: summary.state,
    source: candidate.source,
    evidence: [...new Set([...current.evidence, ...candidate.evidence])],
    findings,
    version: candidate.version,
    confirmedVersion: null,
    confirmedAt: null,
  };
}

/** Compatibility wrapper: an unbound or stale result is a no-op, never a mutation. */
export function applyParseResult(state: EngineState, result: ParseResult): EngineState {
  return tryApplyParseResult(state, result).state;
}

/** Compatibility wrapper: an unbound or stale correction is a no-op, never a mutation. */
export function applyTargetedParseResult<K extends ClinicalField>(state: EngineState, result: TargetedParseResult<K>): EngineState {
  return tryApplyTargetedParseResult(state, result).state;
}

export function updateNotes(state: EngineState, notes: string, transcript = state.visit.transcript): EngineState {
  if (notes === state.visit.notes && transcript === state.visit.transcript) return state;
  return freezeClone({
    ...state, visit: { ...state.visit, notes, transcript }, acknowledgement: null,
    activeParseRequest: state.activeParseRequest?.kind === 'full' ? null : state.activeParseRequest,
  });
}

export function interpretConfirmationResponse(text: string): 'yes' | 'no' | 'ambiguous' | 'none' {
  if (/[?？]\s*$/u.test(text.trim())) return 'none';
  const response = normalizeText(text).replace(/[.,!?।]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!response) return 'none';
  const yes = /(?:^|\s)(?:haan|han|ha|हाँ|हां|हा|हँ|हाँजी|हांजी|yes|sahi|सही|theek|thik|ठीक|correct|ok|okay|bilkul|बिल्कुल)(?:\s|$)/u.test(response);
  const no = /(?:^|\s)(?:nahin|nahi|na|नहीं|नही|नहि|ना|no|galat|गलत|wrong)(?:\s|$)/u.test(response);
  if (yes && no) return 'ambiguous';
  const acceptedYes = [
    'haan', 'han', 'ha', 'हाँ', 'हां', 'हा', 'हँ', 'हाँजी', 'हांजी', 'yes', 'ji', 'जी',
    'haan haan', 'हाँ हाँ', 'हां हां', 'han han',
    'ji haan', 'ji han', 'जी हाँ', 'जी हां', 'haan ji', 'han ji', 'हाँ जी', 'हां जी',
    'ji haan sahi hai', 'ji han sahi hai', 'जी हाँ सही है', 'जी हां सही है',
    'haan ji sahi hai', 'han ji sahi hai', 'हाँ जी सही है', 'हां जी सही है',
    'ji haan theek hai', 'ji han theek hai', 'जी हाँ ठीक है', 'जी हां ठीक है',
    'ji sahi hai', 'जी सही है', 'ji theek hai', 'जी ठीक है',
    'haan sahi hai', 'हाँ सही है', 'हां सही है', 'हाँ सही', 'हां सही', 'sahi hai', 'सही है', 'सही', 'सही है जी',
    'theek hai', 'thik hai', 'ठीक है', 'ठीक', 'ठीक है जी', 'haan theek hai', 'हाँ ठीक है', 'हां ठीक है', 'हाँ ठीक', 'हां ठीक',
    'यह सही है', 'हाँ यह सही है', 'हां यह सही है',
    'correct', 'yes correct', 'yes it is', 'correct hai', 'ok', 'okay', 'ok hai', 'okay hai',
    'बिल्कुल', 'बिल्कुल सही', 'बिल्कुल सही है', 'जी बिल्कुल', 'हाँ बिल्कुल', 'bilkul', 'bilkul sahi', 'bilkul sahi hai',
  ];
  const acceptedNo = [
    'nahin', 'nahi', 'na', 'नहीं', 'नही', 'नहि', 'ना', 'no',
    'ji nahi', 'ji nahin', 'जी नहीं', 'जी नही', 'जी ना', 'नहीं जी', 'नही जी', 'ना जी',
    'nahi nahi', 'नहीं नहीं', 'नहीं है', 'नही है',
    'galat hai', 'गलत है', 'गलत', 'nahi galat hai', 'nahin galat hai', 'नहीं गलत है', 'नही गलत है', 'नहीं गलत',
    'wrong', 'no wrong', 'बदलें', 'नहीं बदलें', 'nahi badlen', 'बदलो', 'बदलना है', 'no change',
  ];
  if (acceptedYes.includes(response)) return 'yes';
  if (acceptedNo.includes(response)) return 'no';
  return 'none';
}

export function beginConfirmation(state: EngineState, field: RequiredField): EngineState {
  if (!currentContextMatches(state) || !validWorkingVisit(state.visit) || !isPresentCandidate(state, field)) {
    return freezeClone({ ...state, activePrompt: null });
  }
  const sequence = state.promptSequence + 1;
  const prompt: ConfirmationPrompt = {
    draftId: state.visit.id,
    beneficiaryId: state.visit.beneficiaryId,
    sessionId: state.sessionId,
    promptId: `${state.sessionId}:${sequence}`,
    field,
    version: state.visit[field].version,
    valueKey: fieldValueKey(field, state.visit[field]),
  };
  return freezeClone({ ...state, promptSequence: sequence, activePrompt: prompt });
}

export function respondToConfirmation(
  state: EngineState,
  event: ConfirmationEvent,
  clock: Clock,
): { state: EngineState; outcome: 'confirmed' | 'rejected' | 'ignored'; reason?: string } {
  const prompt = state.activePrompt;
  if (!prompt || !currentContextMatches(state) || !validWorkingVisit(state.visit)) {
    return { state, outcome: 'ignored', reason: 'NO_ACTIVE_CONTEXT' };
  }
  const { response, ...receivedPrompt } = event;
  if (keyOf(receivedPrompt) !== keyOf(prompt)
    || prompt.sessionId !== state.sessionId || prompt.draftId !== state.visit.id
    || prompt.beneficiaryId !== state.visit.beneficiaryId
    || prompt.version !== state.visit[prompt.field].version
    || prompt.valueKey !== fieldValueKey(prompt.field, state.visit[prompt.field])
    || !isPresentCandidate(state, prompt.field)) {
    return { state, outcome: 'ignored', reason: 'STALE_CONFIRMATION' };
  }
  const interpreted = interpretConfirmationResponse(response);
  if (interpreted === 'ambiguous' || interpreted === 'none') {
    return { state, outcome: 'ignored', reason: interpreted === 'ambiguous' ? 'AMBIGUOUS_RESPONSE' : 'NO_EXPLICIT_RESPONSE' };
  }
  if (interpreted === 'no') {
    const next = replaceFieldCandidate(state, prompt.field, state.visit[prompt.field]);
    return { state: next, outcome: 'rejected' };
  }
  let confirmedAt: string;
  try { confirmedAt = clock().toISOString(); }
  catch { return { state, outcome: 'ignored', reason: 'INVALID_CONFIRMATION_TIME' }; }
  if (!isUTCInstant(confirmedAt) || Date.parse(confirmedAt) < Date.parse(state.visit.createdAt)) {
    return { state, outcome: 'ignored', reason: 'INVALID_CONFIRMATION_TIME' };
  }
  const field = state.visit[prompt.field];
  return {
    state: freezeClone({
      ...state,
      visit: { ...state.visit, [prompt.field]: { ...field, state: 'confirmed', confirmedVersion: field.version, confirmedAt } },
      confirmationReceipts: { ...state.confirmationReceipts, [prompt.field]: { ...prompt, confirmedAt } },
      activePrompt: null,
      acknowledgement: null,
    }),
    outcome: 'confirmed',
  };
}

export function isCurrentFieldConfirmed(state: EngineState, field: RequiredField): boolean {
  const value = state.visit[field];
  const receipt = state.confirmationReceipts[field];
  return currentContextMatches(state) && isPresentCandidate(state, field)
    && value.state === 'confirmed' && value.confirmedVersion === value.version
    && isUTCInstant(value.confirmedAt) && Date.parse(value.confirmedAt) >= Date.parse(state.visit.createdAt)
    && receipt !== undefined && receipt.field === field
    && receipt.sessionId === state.sessionId && receipt.draftId === state.visit.id
    && receipt.beneficiaryId === state.visit.beneficiaryId && receipt.version === value.version
    && receipt.confirmedAt === value.confirmedAt && receipt.valueKey === fieldValueKey(field, value);
}

export function getFieldsNeedingConfirmation(state: EngineState): RequiredField[] {
  return REQUIRED_FIELD_ORDER.filter((field) => isPresentCandidate(state, field) && !isCurrentFieldConfirmed(state, field));
}

export function getUnresolvedRequiredFields(state: EngineState): RequiredField[] {
  return REQUIRED_FIELD_ORDER.filter((field) => !isPresentCandidate(state, field));
}

export function getNextRequiredField(state: EngineState): { field: RequiredField; action: 'confirm' | 'correct' } | null {
  const present = getFieldsNeedingConfirmation(state)[0];
  if (present) return { field: present, action: 'confirm' };
  const unresolved = getUnresolvedRequiredFields(state)[0];
  return unresolved ? { field: unresolved, action: 'correct' } : null;
}

export function isFinalReviewEligible(state: EngineState): boolean {
  return currentContextMatches(state) && validWorkingVisit(state.visit)
    && REQUIRED_FIELD_ORDER.every((field) => isCurrentFieldConfirmed(state, field))
    && OPTIONAL_FIELDS.every((field) => {
      const value = state.visit[field];
      if (optionalFindingsIssue(field, value) !== null) return false;
      if (value.state === 'missing' && value.value === null) return true;
      if (!validMetadata(value) || !validateClinicalField(field, value.value, state.visit.visitDate).valid) return false;
      return value.state === 'needs_confirmation' || value.state === 'confirmed'
        && value.confirmedVersion === value.version && isUTCInstant(value.confirmedAt)
        && Date.parse(value.confirmedAt) >= Date.parse(state.visit.createdAt);
    });
}

export function acknowledgeFinalReview(state: EngineState, input: FinalReviewInput, clock: Clock): EngineState {
  const acknowledgedAt = clock().toISOString();
  const latestConfirmation = Math.max(Date.parse(state.visit.createdAt), ...CLINICAL_FIELDS.map((field) => {
    const timestamp = state.visit[field].confirmedAt;
    return isUTCInstant(timestamp) ? Date.parse(timestamp) : 0;
  }));
  if (!isUTCInstant(acknowledgedAt) || Date.parse(acknowledgedAt) < latestConfirmation) {
    throw new RangeError('Final acknowledgement requires a valid current UTC instant.');
  }
  let visit = state.visit;
  if (input.optional === true) {
    for (const field of OPTIONAL_FIELDS) {
      const value = visit[field];
      if (value.state === 'needs_confirmation' && validMetadata(value)
        && validateClinicalField(field, value.value, visit.visitDate).valid && optionalFindingsIssue(field, value) === null
        && (value.findings === undefined || summarizeFindings(value.findings).state === 'needs_confirmation')) {
        visit = { ...visit, [field]: { ...value, state: 'confirmed', confirmedVersion: value.version, confirmedAt: acknowledgedAt } };
      }
    }
  }
  return freezeClone({
    ...state,
    visit,
    acknowledgement: {
      ...input,
      draftId: state.visit.id,
      beneficiaryId: state.visit.beneficiaryId,
      sessionId: state.sessionId,
      recordKey: getRecordFingerprint(visit),
      acknowledgedAt,
    },
  });
}

export function getSaveEligibility(state: EngineState): SaveEligibility {
  const reasons: SaveRejection[] = [];
  if (!currentContextMatches(state)) reasons.push({ code: 'IDENTITY_MISMATCH', message: 'Record identity differs from the selected draft context.' });
  if (!validWorkingVisit(state.visit)) reasons.push({ code: 'INVALID_DRAFT', message: 'Only an unsaved working ANC draft can be finalized.' });
  for (const field of REQUIRED_FIELD_ORDER) {
    const value = state.visit[field];
    if (value.state === 'ambiguous') reasons.push({ code: 'REQUIRED_FIELD_AMBIGUOUS', field, message: 'Choose an unambiguous value before confirmation.' });
    else if (value.value === null || value.state === 'missing') reasons.push({ code: 'REQUIRED_FIELD_MISSING', field, message: 'This required field is missing.' });
    else if (value.state === 'invalid' || !validMetadata(value)
      || !validateClinicalField(field, value.value, state.visit.visitDate).valid) {
      reasons.push({ code: 'REQUIRED_FIELD_INVALID', field, message: 'This required field fails prototype data-quality validation.' });
    } else if (!isCurrentFieldConfirmed(state, field)) {
      reasons.push({ code: value.state === 'confirmed' ? 'CONFIRMATION_MISMATCH' : 'REQUIRED_FIELD_UNCONFIRMED', field, message: 'Explicit confirmation must match the current value, evidence, version and session.' });
    }
  }
  for (const field of OPTIONAL_FIELDS) {
    const value = state.visit[field];
    const issue = optionalFindingsIssue(field, value);
    if (issue === 'INVALID') {
      reasons.push({ code: 'OPTIONAL_FIELD_INVALID', field, message: 'Optional facts must be supported values with original evidence.' });
      continue;
    }
    if (issue === 'AMBIGUOUS') {
      reasons.push({ code: 'OPTIONAL_FIELD_UNRESOLVED', field, message: 'Clarify ambiguous optional facts; acknowledgment cannot choose a value.' });
      continue;
    }
    if (value.state === 'missing' && value.value === null) continue;
    if (value.state === 'ambiguous') reasons.push({ code: 'OPTIONAL_FIELD_UNRESOLVED', field, message: 'Clarify ambiguous optional facts; acknowledgment cannot choose a value.' });
    else if ((value.state !== 'confirmed' && value.state !== 'needs_confirmation') || !validMetadata(value)
      || !validateClinicalField(field, value.value, state.visit.visitDate).valid) {
      reasons.push({ code: 'OPTIONAL_FIELD_INVALID', field, message: 'Optional facts must be supported values with original evidence.' });
    } else if (value.state !== 'confirmed' || value.confirmedVersion !== value.version
      || !isUTCInstant(value.confirmedAt) || Date.parse(value.confirmedAt) < Date.parse(state.visit.createdAt)) {
      reasons.push({ code: 'OPTIONAL_FIELD_UNCONFIRMED', field, message: 'Final review must acknowledge the exact current optional field version.' });
    }
  }
  const ack = state.acknowledgement;
  if (ack?.identity !== true) reasons.push({ code: 'FINAL_IDENTITY_ACK_REQUIRED', message: 'Explicitly acknowledge the selected patient identity.' });
  if (ack?.record !== true) reasons.push({ code: 'FINAL_RECORD_ACK_REQUIRED', message: 'Explicitly acknowledge the final record.' });
  if (ack?.optional !== true) reasons.push({ code: 'OPTIONAL_ACK_REQUIRED', message: 'Review the optional facts, including unknown information.' });
  if (ack?.notes !== true) reasons.push({ code: 'NOTES_ACK_REQUIRED', message: 'Review residual notes and additional numbers.' });
  if (ack && (ack.draftId !== state.visit.id || ack.beneficiaryId !== state.visit.beneficiaryId
    || ack.sessionId !== state.sessionId || ack.recordKey !== getRecordFingerprint(state.visit)
    || !isUTCInstant(ack.acknowledgedAt) || Date.parse(ack.acknowledgedAt) < Date.parse(state.visit.createdAt)
    || CLINICAL_FIELDS.some((field) => {
      const timestamp = state.visit[field].confirmedAt;
      return isUTCInstant(timestamp) && Date.parse(ack.acknowledgedAt) < Date.parse(timestamp);
    }))) {
    reasons.push({ code: 'FINAL_ACK_STALE', message: 'The final acknowledgment belongs to a different or changed record.' });
  }
  return { eligible: reasons.length === 0, reasons };
}

/** Every ambiguous optional finding that Phase 3 must clarify or acknowledge as unknown. */
export function getOptionalClarifications(state: EngineState): OptionalClarification[] {
  return OPTIONAL_FIELDS.flatMap((field) => {
    const findings = state.visit[field].findings;
    if (!Array.isArray(findings)) return [];
    return findings
      .filter(({ status }) => status === 'ambiguous')
      .map(({ concept, context, evidence }) => ({ field, concept, context, evidence: [...evidence] }));
  });
}

/**
 * Resolves one ambiguous optional finding. Any rejection returns the identical state object.
 * An accepted resolution is a new field version, so it clears the final acknowledgment.
 */
export function resolveOptionalFinding(state: EngineState, request: OptionalFindingResolutionRequest): OptionalFindingResolutionOutcome {
  const rejected = (reason: string): OptionalFindingResolutionOutcome => ({ state, outcome: 'rejected', reason });
  if (!currentContextMatches(state) || !validWorkingVisit(state.visit)) return rejected('INVALID_ENGINE_STATE');
  if (request.draftId !== state.visit.id || request.beneficiaryId !== state.visit.beneficiaryId
    || request.sessionId !== state.sessionId) return rejected('CONTEXT_MISMATCH');
  if (!isOptionalField(request.field)) return rejected('FIELD_NOT_OPTIONAL');
  const field = state.visit[request.field];
  if (request.fieldVersion !== field.version) return rejected('VERSION_STALE');
  if (!Array.isArray(field.findings) || optionalFindingsInvalid(request.field, field)) return rejected('FINDINGS_INVALID');
  const index = field.findings.findIndex(({ concept }) => concept === request.concept);
  if (index < 0) return rejected('NO_FINDING');
  if (field.findings[index]!.status !== 'ambiguous') return rejected('FINDING_NOT_AMBIGUOUS');
  if (typeof request.evidence !== 'string' || request.evidence.trim().length === 0) return rejected('EVIDENCE_REQUIRED');
  if (request.resolution !== 'present' && request.resolution !== 'absent' && request.resolution !== 'unresolved') {
    return rejected('RESOLUTION_INVALID');
  }
  if (!SOURCES.includes(request.source)) return rejected('SOURCE_INVALID');
  if (request.resolution === 'present' && request.concept === GENERAL_ABSENCE_SENTINEL[request.field]) {
    return rejected('RESOLUTION_INVALID');
  }
  const sentinel = GENERAL_ABSENCE_SENTINEL[request.field];
  if (request.concept === sentinel && request.resolution === 'absent'
    && field.findings.some(({ concept, status }) => concept !== sentinel && status === 'present')) {
    return rejected('RESOLUTION_INVALID');
  }
  if (request.concept !== sentinel && request.resolution === 'present'
    && field.findings.some(({ concept, status }) => concept === sentinel && status === 'absent')) {
    return rejected('RESOLUTION_INVALID');
  }

  const original = field.findings[index]!;
  const resolved: ReportedFinding = request.resolution === 'unresolved'
    ? { concept: original.concept, status: 'unresolved', context: 'acknowledged_unknown', evidence: [...new Set([...original.evidence, request.evidence])] }
    : { concept: original.concept, status: request.resolution, context: 'clarified', evidence: [...new Set([...original.evidence, request.evidence])] };
  const findings = field.findings.map((item, position) => (position === index ? resolved : item));
  const summary = summarizeFindings(findings);
  if (!validateOptionalFindings(request.field, summary.value, findings).valid) return rejected('FINDINGS_INVALID');
  return {
    state: replaceFieldCandidate(state, request.field, {
      value: summary.value,
      state: summary.state,
      source: request.source,
      evidence: [...new Set([...field.evidence, request.evidence])],
      findings,
      version: field.version,
      confirmedVersion: null,
      confirmedAt: null,
    }),
    outcome: 'applied',
  };
}

/** Partitions unresolved required fields and lists optional findings, so Phase 3 can tell them apart. */
export function getRecordStatusSummary(state: EngineState): RecordStatusSummary {
  const summary: RecordStatusSummary = {
    missingRequired: [], invalidRequired: [], ambiguousRequired: [], unconfirmedRequired: [],
    invalidOptional: [], confirmedOptional: [], optionalClarifications: getOptionalClarifications(state),
  };
  for (const field of REQUIRED_FIELD_ORDER) {
    const value = state.visit[field];
    if (value.state === 'ambiguous') summary.ambiguousRequired.push(field);
    else if (value.state === 'invalid') summary.invalidRequired.push(field);
    else if (value.value === null || value.state === 'missing') summary.missingRequired.push(field);
    else if (!validMetadata(value) || !validateClinicalField(field, value.value, state.visit.visitDate).valid) summary.invalidRequired.push(field);
    else if (!isCurrentFieldConfirmed(state, field)) summary.unconfirmedRequired.push(field);
  }
  for (const field of OPTIONAL_FIELDS) {
    const value = state.visit[field];
    const issue = optionalFindingsIssue(field, value);
    if (value.state === 'invalid' || issue === 'INVALID') summary.invalidOptional.push(field);
    else if (value.state === 'confirmed' && issue === null) summary.confirmedOptional.push({ field, findings: [...(value.findings ?? [])] });
  }
  return summary;
}

export function validateForFinalization(state: EngineState):
  { ok: false; reasons: SaveRejection[] } | { ok: true; candidate: FinalizationCandidate } {
  const eligibility = getSaveEligibility(state);
  if (!eligibility.eligible) return { ok: false, reasons: eligibility.reasons };
  return {
    ok: true,
    candidate: freezeClone({
      visit: { ...state.visit, flags: [], ruleVersion: '' },
      identity: state.identity,
      sessionId: state.sessionId,
      confirmationReceipts: state.confirmationReceipts as Record<RequiredField, ConfirmationReceipt>,
      acknowledgement: state.acknowledgement as FinalReviewAcknowledgement,
    }),
  };
}
