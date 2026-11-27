import type { Clock } from '../clock';
import { isISODate, isUTCInstant } from '../date';
import {
  REQUIRED_FIELD_ORDER,
  type ClinicalField,
  type ClinicalValues,
  type DraftIdentity,
  type ParseResult,
  type RequiredField,
  type TargetedParseResult,
} from '../engineContracts';
import { normalizeText } from '../language/normalize';
import type { Field, Source, Visit } from '../types';
import { validateClinicalField } from '../validation';

const CLINICAL_FIELDS: readonly ClinicalField[] = [...REQUIRED_FIELD_ORDER, 'symptoms', 'medicinesGiven'];
const OPTIONAL_FIELDS = ['symptoms', 'medicinesGiven'] as const;
const SOURCES: readonly Source[] = ['browser', 'sample', 'typed', 'keypad'];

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
}>;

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
  return keyOf([field, value.value, value.source, value.evidence]);
}

/** Derived rule flags are recomputed after validation and never trusted as source facts. */
export function getRecordFingerprint(visit: Visit): string {
  const sourceRecord = Object.fromEntries(Object.entries(visit).filter(([key]) => key !== 'flags' && key !== 'ruleVersion'));
  return keyOf(sourceRecord);
}

function validIdentity(identity: DraftIdentity): boolean {
  return typeof identity.id === 'string' && identity.id.trim().length > 0
    && typeof identity.beneficiaryId === 'string' && identity.beneficiaryId.trim().length > 0
    && identity.visitType === 'ANC' && identity.revision === 1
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

export function initializeEngine(draft: Visit, sessionId: string): EngineState {
  if (!validWorkingVisit(draft) || !sessionId.trim()) {
    throw new TypeError('A selected working ANC draft and non-empty session ID are required.');
  }
  const visit = freezeClone(draft);
  return freezeClone({
    visit,
    identity: identityOf(visit),
    sessionId,
    promptSequence: 0,
    activePrompt: null,
    confirmationReceipts: {},
    acknowledgement: null,
  });
}

function candidateState<K extends ClinicalField>(state: EngineState, field: K, candidate: Field<ClinicalValues[K]>): Field<ClinicalValues[K]> {
  const previous = state.visit[field];
  if (!Number.isSafeInteger(previous.version) || previous.version < 0) {
    throw new TypeError('Cannot edit a field with an invalid version.');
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
  });
}

/** Only the approved clinical keys are applied; extra runtime identity keys are ignored. */
export function applyParseResult(state: EngineState, result: ParseResult): EngineState {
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

export function applyTargetedParseResult<K extends ClinicalField>(state: EngineState, result: TargetedParseResult<K>): EngineState {
  const next = replaceFieldCandidate(state, result.field, result.candidate);
  const notes = [next.visit.notes, result.notes].filter(Boolean).join('\n');
  const transcript = [next.visit.transcript, result.transcript].filter(Boolean).join('\n');
  return updateNotes(next, notes, transcript);
}

export function updateNotes(state: EngineState, notes: string, transcript = state.visit.transcript): EngineState {
  if (notes === state.visit.notes && transcript === state.visit.transcript) return state;
  return freezeClone({ ...state, visit: { ...state.visit, notes, transcript }, acknowledgement: null });
}

export function interpretConfirmationResponse(text: string): 'yes' | 'no' | 'ambiguous' | 'none' {
  const response = normalizeText(text).replace(/[.,!?।]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!response) return 'none';
  const yes = /(?:^|\s)(?:haan|han|ha|हाँ|हां|yes)(?:\s|$)/u.test(response);
  const no = /(?:^|\s)(?:nahin|nahi|na|नहीं|नही|no)(?:\s|$)/u.test(response);
  if (yes && no) return 'ambiguous';
  const acceptedYes = ['haan', 'han', 'ha', 'हाँ', 'हां', 'yes', 'ji haan', 'जी हाँ', 'जी हां', 'haan sahi hai', 'हाँ सही है', 'हां सही है'];
  const acceptedNo = ['nahin', 'nahi', 'na', 'नहीं', 'नही', 'no', 'ji nahi', 'ji nahin', 'जी नहीं'];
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
        && validateClinicalField(field, value.value, visit.visitDate).valid) {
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
