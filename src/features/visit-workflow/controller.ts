import { systemClock } from '../../domain/clock';
import { createWorkingDraft } from '../../domain/draft';
import {
  acknowledgeFinalReview, beginConfirmation, beginParseRequest, beginTargetedParseRequest,
  cancelParseRequest, freezeClone, getNextRequiredField, getOptionalClarifications,
  getRecordFingerprint, getRecordStatusSummary, getSaveEligibility, initializeEngine,
  isFinalReviewEligible, replaceFieldCandidate, resolveOptionalFinding, respondToConfirmation,
  tryApplyParseResult, tryApplyTargetedParseResult, updateNotes, type EngineState,
} from '../../domain/confirmation';
import { REQUIRED_FIELD_ORDER, type ClinicalField, type RequiredField } from '../../domain/engineContracts';
import type { Field, Visit } from '../../domain/types';
import { parseTargetedField, parseVisit } from '../../domain/parser/parseVisit';
import { prepareRecordFinalization } from '../../domain/process';
import { evaluateProvisionalReview } from '../../domain/rules';
import { isUTCInstant } from '../../domain/date';
import { createInMemoryVisitRepository } from '../../services/persistence/sessionRepository';
import type { PersistedWorkingDraft } from '../../services/persistence/contracts';
import type {
  VisitController, VisitControllerDependencies, VisitSessionContext, VisitWorkflowPhase,
  VisitWorkflowSnapshot, VoiceConsent,
} from './contracts';

const CLINICAL_FIELDS: readonly ClinicalField[] = [...REQUIRED_FIELD_ORDER, 'symptoms', 'medicinesGiven'];
const EDITABLE_PHASES: readonly VisitWorkflowPhase[] = [
  'ready', 'processing', 'extracted', 'confirming', 'correcting', 'asking_missing',
  'manual_field_entry', 'reviewing_optional', 'review', 'error',
];
const CORRECTION_PHASES: readonly VisitWorkflowPhase[] = [
  'correcting', 'asking_missing', 'manual_field_entry', 'reviewing_optional',
];

function required(field: ClinicalField): field is RequiredField {
  return REQUIRED_FIELD_ORDER.includes(field as RequiredField);
}

function initialSnapshot(consent: VoiceConsent = 'unknown'): VisitWorkflowSnapshot {
  return freezeClone({
    phase: 'idle', beneficiary: null, engine: null, context: null, consent,
    transcriptInput: '', submittedTranscript: '', inputMode: 'typed', editingField: null,
    correctionAttempts: { bp: 0, monthsPregnant: 0, followUpDate: 0 },
    rejectedConfirmation: false, error: null, persistenceError: null, review: null, summary: null,
    eligibility: { eligible: false, reasons: [] }, receipt: null,
  });
}

function deriveWorkflow(state: VisitWorkflowSnapshot): VisitWorkflowSnapshot {
  if (!state.engine) return state;
  const { visit, sessionId } = state.engine;
  return {
    ...state,
    review: evaluateProvisionalReview(visit),
    summary: getRecordStatusSummary(state.engine),
    eligibility: getSaveEligibility(state.engine),
    context: { draftId: visit.id, beneficiaryId: visit.beneficiaryId, sessionId },
  };
}

function requireReconfirmation<T>(field: Field<T>): Field<T> {
  if (field.state !== 'confirmed') return field;
  return { ...field, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null };
}

/** Preserve values and versions while asking for fresh session-bound confirmations. */
function recoveredVisit(visit: Visit): Visit {
  return {
    ...visit,
    bp: requireReconfirmation(visit.bp),
    monthsPregnant: requireReconfirmation(visit.monthsPregnant),
    followUpDate: requireReconfirmation(visit.followUpDate),
    symptoms: requireReconfirmation(visit.symptoms),
    medicinesGiven: requireReconfirmation(visit.medicinesGiven),
  };
}

type DraftContent = Omit<PersistedWorkingDraft, 'updatedAt'>;

function draftContent(snapshot: VisitWorkflowSnapshot, step: PersistedWorkingDraft['step']): DraftContent | null {
  if (!snapshot.engine || snapshot.phase === 'finalizing' || snapshot.phase === 'finalized') return null;
  const { transcriptInput, submittedTranscript, inputMode } = snapshot;
  return { visit: snapshot.engine.visit, transcriptInput, submittedTranscript, inputMode, step };
}

function durableClinicalFingerprint(visit: Visit): string {
  return getRecordFingerprint({
    ...visit, status: 'working', savedAt: null, syncStatus: 'not_queued', syncedAt: null,
    verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null,
  });
}

/** One observable workflow owns every domain transition; UI components hold no clinical state. */
export function createVisitController(dependencies: VisitControllerDependencies = {}): VisitController {
  const clock = dependencies.clock ?? systemClock;
  const createId = dependencies.createId ?? (() => crypto.randomUUID());
  const parser = dependencies.parser ?? { full: parseVisit, targeted: parseTargetedField };
  const { persistence } = dependencies;
  const repository = persistence ?? dependencies.repository ?? createInMemoryVisitRepository({ clock });
  const stored = persistence?.getSnapshot();
  const storedDraft = stored?.workingDraft;
  const listeners = new Set<() => void>();
  // A durable grant is historical evidence, not authorization for this new runtime.
  // This also protects reload after a revocation write was denied by the browser.
  let snapshot = initialSnapshot(stored?.consent === 'granted' ? 'unknown' : stored?.consent);
  let draftStep: PersistedWorkingDraft['step'] = storedDraft?.step ?? 'capture';
  let lastDraftKey: string | null = null;
  let pendingConsent: VoiceConsent | null = null;
  let generation = 0;
  let processingReturnPhase: VisitWorkflowPhase = 'ready';

  if (stored && storedDraft) {
    const beneficiary = stored.beneficiaries.find((item) => item.id === storedDraft.visit.beneficiaryId);
    if (beneficiary) {
      const engine = initializeEngine(recoveredVisit(storedDraft.visit), createId());
      snapshot = freezeClone(deriveWorkflow({
        ...snapshot, beneficiary, engine,
        phase: snapshot.consent === 'unknown' ? 'consent_required' : draftStep === 'review' ? 'extracted' : 'ready',
        transcriptInput: storedDraft.transcriptInput, submittedTranscript: storedDraft.submittedTranscript,
        inputMode: storedDraft.inputMode,
      }));
      lastDraftKey = JSON.stringify(draftContent(snapshot, draftStep));
    }
  }

  const cancelSpeech = () => dependencies.cancelSpeech?.();
  /** The temporary adapter can finish asynchronously and needs its own record cleanup. */
  function abandonFinalization() {
    if (!persistence && snapshot.phase === 'finalizing' && snapshot.context) repository.discard(snapshot.context.draftId);
  }

  function persistDraft(next: VisitWorkflowSnapshot): boolean {
    if (!persistence) return true;
    const content = draftContent(next, draftStep);
    if (!content) return true;
    const key = JSON.stringify(content);
    if (key === lastDraftKey) return true;
    if (!persistence.saveDraft({ ...content, updatedAt: clock().toISOString() }).ok) return false;
    lastDraftKey = key;
    return true;
  }

  function publish(patch: Partial<VisitWorkflowSnapshot>, writeDraft = true) {
    const next = deriveWorkflow({ ...snapshot, ...patch });
    let persistenceError = next.persistenceError;
    if (persistence && writeDraft && next.engine && next.phase !== 'finalizing' && next.phase !== 'finalized') {
      if (next.phase !== 'consent_required') {
        const isCapture = next.phase === 'ready' || next.phase === 'error' || (next.phase === 'processing' && next.editingField === null);
        draftStep = isCapture ? 'capture' : 'review';
      }
      if (!persistDraft(next)) persistenceError = 'DRAFT_WRITE_FAILED';
      else if (persistenceError === 'DRAFT_WRITE_FAILED') persistenceError = null;
    }
    if (pendingConsent !== null && (persistenceError === null || persistenceError === 'DRAFT_WRITE_FAILED')) {
      persistenceError = 'CONSENT_WRITE_FAILED';
    }
    snapshot = freezeClone({ ...next, persistenceError });
    for (const listener of listeners) listener();
  }

  function writeConsent(consent: VoiceConsent): boolean {
    const ok = !persistence || persistence.updatePreferences({ consent }).ok;
    pendingConsent = ok ? null : consent;
    return ok;
  }

  function failedDiscardOrReset(code: 'DISCARD_FAILED' | 'RESET_FAILED') {
    const { engine, phase, consent } = snapshot;
    if (!engine || phase === 'finalized') {
      publish({ persistenceError: code }, false);
      return;
    }
    if (persistence?.getSnapshot()?.savedVisits.some((visit) => visit.id === engine.visit.id)) {
      // Finalization committed before the rejected action. Its record remains in history.
      snapshot = initialSnapshot(consent);
      publish({ persistenceError: code }, false);
      return;
    }
    publish({
      engine: clearInteraction(engine), editingField: null, rejectedConfirmation: false, error: null,
      phase: phase === 'consent_required' ? phase : draftStep === 'review' ? 'extracted' : 'ready',
      persistenceError: code,
    }, false);
  }
  function matches(context: VisitSessionContext | null | undefined): boolean {
    return !!context && !!snapshot.context && !!snapshot.engine
      && context.draftId === snapshot.context.draftId
      && context.beneficiaryId === snapshot.context.beneficiaryId
      && context.sessionId === snapshot.context.sessionId;
  }
  function clearInteraction(engine: EngineState, clearAcknowledgment = true): EngineState {
    const cancelled = cancelParseRequest(engine);
    return freezeClone({
      ...cancelled, activePrompt: null,
      acknowledgement: clearAcknowledgment ? null : cancelled.acknowledgement,
    });
  }
  function nextRequired(engine: EngineState) {
    const next = getNextRequiredField(engine);
    if (!next) {
      publish({ engine: clearInteraction(engine), phase: 'reviewing_optional', editingField: null, error: null, rejectedConfirmation: false });
    } else if (next.action === 'confirm') {
      publish({ engine: beginConfirmation(clearInteraction(engine), next.field), phase: 'confirming', editingField: null, error: null, rejectedConfirmation: false });
    } else {
      const begun = beginTargetedParseRequest(clearInteraction(engine), next.field);
      publish({
        engine: begun.state, phase: snapshot.correctionAttempts[next.field] >= 2 ? 'manual_field_entry' : 'asking_missing',
        editingField: next.field, error: null, rejectedConfirmation: false,
      });
    }
  }
  function correctionFailed(engine: EngineState, field: ClinicalField, code: 'INVALID_CORRECTION' | 'PARSE_FAILED') {
    const attempts = { ...snapshot.correctionAttempts };
    if (required(field)) attempts[field] += 1;
    const manual = required(field) && (attempts[field] >= 2 || snapshot.rejectedConfirmation);
    const begun = beginTargetedParseRequest(clearInteraction(engine), field);
    publish({
      engine: begun.state, correctionAttempts: attempts, error: code,
      phase: !required(field) ? 'reviewing_optional' : manual ? 'manual_field_entry' : 'correcting',
      editingField: field,
    });
  }

  const controller: VisitController = {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start(beneficiary, consent = snapshot.consent) {
      if (snapshot.engine || snapshot.phase !== 'idle') return false;
      if (persistence) {
        const selected = persistence.getSnapshot()?.beneficiaries.find((item) => item.id === beneficiary.id);
        if (!selected) return false;
        beneficiary = selected;
        consent = snapshot.consent;
      }
      try {
        const draft = createWorkingDraft(beneficiary, { clock, createId });
        const engine = initializeEngine(draft, createId());
        generation += 1;
        cancelSpeech();
        draftStep = 'capture';
        lastDraftKey = null;
        snapshot = initialSnapshot(consent);
        publish({ beneficiary, engine, consent, phase: consent === 'unknown' ? 'consent_required' : 'ready' });
        return true;
      } catch { return false; }
    },
    consent(decision, context) {
      if (!matches(context) || snapshot.phase !== 'consent_required'
        || (decision !== 'granted' && decision !== 'declined')) return false;
      cancelSpeech();
      if (!writeConsent(decision)) {
        // Manual documentation never depends on a successful permission write.
        publish(decision === 'declined' ? {
          consent: 'declined', phase: draftStep === 'review' ? 'extracted' : 'ready',
          persistenceError: 'CONSENT_WRITE_FAILED',
        } : { persistenceError: 'CONSENT_WRITE_FAILED' }, false);
        return false;
      }
      publish({
        consent: decision, phase: persistence && draftStep === 'review' ? 'extracted' : 'ready',
        error: null, persistenceError: null,
      });
      return true;
    },
    revokeConsent() {
      if (snapshot.phase !== 'finalizing') generation += 1;
      cancelSpeech();
      const ok = writeConsent('unknown');
      const persistenceError = ok ? null : 'CONSENT_WRITE_FAILED';
      if (!snapshot.engine || snapshot.phase === 'finalized' || snapshot.phase === 'finalizing') {
        publish({ consent: 'unknown', persistenceError }, false);
        return ok;
      }
      publish({
        engine: clearInteraction(snapshot.engine), consent: 'unknown', phase: 'consent_required',
        editingField: null, error: null, persistenceError,
      });
      return ok;
    },
    retryPersistence() {
      if (pendingConsent === 'unknown') return controller.revokeConsent();
      if (pendingConsent === 'declined') {
        if (!writeConsent('declined')) return false;
        publish({ persistenceError: null });
        return snapshot.persistenceError === null;
      }
      if (pendingConsent && snapshot.context) return controller.consent(pendingConsent, snapshot.context);
      if (snapshot.persistenceError !== 'DRAFT_WRITE_FAILED' || !snapshot.engine) return false;
      publish({});
      return snapshot.persistenceError === null;
    },
    setTranscriptInput(text, context) {
      if (!matches(context) || !['ready', 'processing', 'extracted', 'error'].includes(snapshot.phase)) return false;
      publish({ transcriptInput: text });
      return true;
    },
    async submitTranscript(text, source, context) {
      if (!matches(context) || !snapshot.engine
        || !['ready', 'processing', 'extracted', 'error'].includes(snapshot.phase)
        || !['typed', 'sample', 'browser'].includes(source)
        // Live recognition text is accepted only with explicit recording consent.
        || (source === 'browser' && snapshot.consent !== 'granted')) return;
      const ticket = ++generation;
      cancelSpeech();
      const clean = clearInteraction(snapshot.engine);
      if (!text.trim()) {
        publish({ engine: clean, transcriptInput: text, inputMode: source, error: 'EMPTY_INPUT', phase: 'error' });
        return;
      }
      const begun = beginParseRequest(clean);
      const parseContext = { draft: begun.state.visit, source, origin: begun.origin };
      processingReturnPhase = 'ready';
      publish({
        engine: begun.state, phase: 'processing', transcriptInput: text, submittedTranscript: text,
        inputMode: source, editingField: null, error: null,
      });
      try {
        const result = await parser.full(text, parseContext);
        if (ticket !== generation || !matches(context) || !snapshot.engine) return;
        // The origin captured at submission is never supplied or replaced on arrival.
        if (result.origin?.requestId !== begun.origin.requestId) return;
        const applied = tryApplyParseResult(snapshot.engine, result);
        if (applied.outcome !== 'applied') return;
        const useful = CLINICAL_FIELDS.some((field) => applied.state.visit[field].value !== null
          || applied.state.visit[field].state === 'invalid' || applied.state.visit[field].state === 'ambiguous'
          || (applied.state.visit[field].findings?.length ?? 0) > 0);
        publish({ engine: applied.state, phase: useful ? 'extracted' : 'error', error: useful ? null : 'NO_INFORMATION' });
      } catch {
        if (ticket !== generation || !matches(context) || !snapshot.engine) return;
        publish({ engine: clearInteraction(snapshot.engine), phase: 'error', error: 'PARSE_FAILED' });
      }
    },
    continue(context) {
      if (!matches(context) || !snapshot.engine) return false;
      if (snapshot.phase === 'extracted') {
        generation += 1;
        cancelSpeech();
        nextRequired(snapshot.engine);
        return true;
      }
      if (snapshot.phase === 'reviewing_optional' && snapshot.editingField === null) {
        if (getOptionalClarifications(snapshot.engine).length > 0 || !isFinalReviewEligible(snapshot.engine)) {
          publish({ error: 'OPTIONAL_UNRESOLVED' });
          return false;
        }
        generation += 1;
        cancelSpeech();
        publish({ phase: 'review', engine: clearInteraction(snapshot.engine), error: null });
        return true;
      }
      return false;
    },
    confirm(event) {
      if (snapshot.phase !== 'confirming' || !snapshot.engine) return false;
      const result = respondToConfirmation(snapshot.engine, event, clock);
      if (result.outcome === 'ignored') return false;
      generation += 1;
      cancelSpeech();
      if (result.outcome === 'confirmed') nextRequired(result.state);
      else {
        const field = event.field;
        // A second rejected read-back for the same correction goes straight to manual entry (FR-09).
        const attempts = { ...snapshot.correctionAttempts, [field]: snapshot.correctionAttempts[field] + 1 };
        const begun = beginTargetedParseRequest(clearInteraction(result.state), field);
        publish({
          engine: begun.state, phase: snapshot.rejectedConfirmation ? 'manual_field_entry' : 'correcting',
          editingField: field, correctionAttempts: attempts, rejectedConfirmation: true, error: null,
        });
      }
      return true;
    },
    editField(field, context) {
      if (!matches(context) || !snapshot.engine || !EDITABLE_PHASES.includes(snapshot.phase)
        || !CLINICAL_FIELDS.includes(field)) return false;
      generation += 1;
      cancelSpeech();
      const changed = replaceFieldCandidate(clearInteraction(snapshot.engine), field, snapshot.engine.visit[field]);
      const begun = beginTargetedParseRequest(changed, field);
      publish({
        engine: begun.state, phase: required(field) ? 'correcting' : 'reviewing_optional',
        editingField: field, rejectedConfirmation: false, error: null,
      });
      return true;
    },
    useManualControl(context) {
      const field = snapshot.editingField;
      if (!matches(context) || !snapshot.engine || !field || !required(field)
        || ![...CORRECTION_PHASES, 'processing'].includes(snapshot.phase)) return false;
      generation += 1;
      cancelSpeech();
      const begun = beginTargetedParseRequest(clearInteraction(snapshot.engine), field);
      publish({ engine: begun.state, phase: 'manual_field_entry', error: null });
      return true;
    },
    failVoiceCorrection(origin) {
      const field = origin.field;
      if (!snapshot.engine || !matches(origin) || !required(field) || snapshot.editingField !== field
        || !['asking_missing', 'correcting'].includes(snapshot.phase)) return false;
      const active = snapshot.engine.activeParseRequest;
      if (active?.kind !== 'targeted' || active.origin.requestId !== origin.requestId
        || active.origin.fieldVersion !== origin.fieldVersion) return false;
      const attempts = { ...snapshot.correctionAttempts, [field]: snapshot.correctionAttempts[field] + 1 };
      const manual = snapshot.rejectedConfirmation || attempts[field] >= 2;
      publish({ correctionAttempts: attempts, phase: manual ? 'manual_field_entry' : snapshot.phase });
      return true;
    },
    async submitCorrection(text, source, origin) {
      if (!snapshot.engine || !snapshot.context || !CORRECTION_PHASES.includes(snapshot.phase)
        || !['typed', 'keypad', 'browser'].includes(source)
        || (source === 'browser' && (snapshot.consent !== 'granted' || snapshot.phase === 'manual_field_entry'))) return;
      const active = snapshot.engine.activeParseRequest;
      if (!active || active.kind !== 'targeted' || snapshot.editingField !== origin.field
        || active.origin.requestId !== origin.requestId || active.origin.fieldVersion !== origin.fieldVersion
        || !matches(origin) || origin.fieldVersion !== snapshot.engine.visit[origin.field].version) return;
      const context = snapshot.context;
      const field = origin.field;
      const ticket = ++generation;
      cancelSpeech();
      const parseContext = { draft: snapshot.engine.visit, source, origin: active.origin };
      processingReturnPhase = snapshot.phase;
      publish({ phase: 'processing', error: null });
      try {
        const result = await parser.targeted(field, text, parseContext);
        if (ticket !== generation || !matches(context) || !snapshot.engine) return;
        if (result.origin?.requestId !== origin.requestId) return;
        const applied = tryApplyTargetedParseResult(snapshot.engine, result);
        if (applied.outcome !== 'applied') return;
        const candidate = applied.state.visit[field];
        const valid = candidate.state === 'needs_confirmation' || (!required(field) && candidate.state === 'missing');
        if (!valid) {
          correctionFailed(applied.state, field, 'INVALID_CORRECTION');
          return;
        }
        if (required(field)) {
          publish({ engine: beginConfirmation(applied.state, field), phase: 'confirming', editingField: null, error: null });
        } else {
          publish({ engine: applied.state, phase: 'reviewing_optional', editingField: null, error: null });
        }
      } catch {
        if (ticket !== generation || !matches(context) || !snapshot.engine) return;
        correctionFailed(snapshot.engine, field, 'PARSE_FAILED');
      }
    },
    editCandidate(field, candidate, context) {
      if (!matches(context) || !snapshot.engine || !EDITABLE_PHASES.includes(snapshot.phase)
        || !CLINICAL_FIELDS.includes(field)) return false;
      generation += 1;
      cancelSpeech();
      const engine = replaceFieldCandidate(clearInteraction(snapshot.engine), field, candidate);
      if (!required(field)) publish({ engine, phase: 'reviewing_optional', editingField: null, error: null });
      else if (engine.visit[field].state === 'needs_confirmation') {
        publish({ engine: beginConfirmation(engine, field), phase: 'confirming', editingField: null, error: null });
      } else {
        const begun = beginTargetedParseRequest(engine, field);
        publish({ engine: begun.state, phase: 'correcting', editingField: field, error: 'INVALID_CORRECTION' });
      }
      return true;
    },
    cancelEdit(context) {
      const field = snapshot.editingField;
      if (!matches(context) || !snapshot.engine || !field || required(field)
        || !['reviewing_optional', 'processing'].includes(snapshot.phase)) return false;
      generation += 1;
      cancelSpeech();
      publish({
        engine: clearInteraction(snapshot.engine, false), phase: 'reviewing_optional', editingField: null, error: null,
      });
      return true;
    },
    resolveFinding(request) {
      if (!snapshot.engine || !['reviewing_optional', 'review'].includes(snapshot.phase) || !matches(request)) return false;
      const outcome = resolveOptionalFinding(cancelParseRequest(snapshot.engine), request);
      if (outcome.outcome !== 'applied') return false;
      generation += 1;
      cancelSpeech();
      publish({ engine: outcome.state, editingField: null, error: null });
      return true;
    },
    editNotes(notes, context) {
      if (!matches(context) || !snapshot.engine || !['reviewing_optional', 'review'].includes(snapshot.phase)) return false;
      generation += 1;
      cancelSpeech();
      publish({ engine: updateNotes(cancelParseRequest(snapshot.engine), notes), error: null });
      return true;
    },
    acknowledge(input, context) {
      if (!matches(context) || !snapshot.engine || snapshot.phase !== 'review') return false;
      try {
        // Final review acknowledgement stays bound to this runtime session and its save action.
        publish({ engine: acknowledgeFinalReview(cancelParseRequest(snapshot.engine), input, clock), error: null }, false);
        return true;
      } catch { return false; }
    },
    async finalize(context) {
      if (!matches(context) || !snapshot.engine) return;
      if (snapshot.phase !== 'review') {
        // Finalization already in flight or completed: nothing new to report.
        if (snapshot.phase !== 'finalizing' && snapshot.phase !== 'finalized') publish({ error: 'FINALIZATION_BLOCKED' });
        return;
      }
      const final = prepareRecordFinalization(snapshot.engine);
      if (!final.ok) { publish({ error: 'FINALIZATION_BLOCKED' }); return; }
      const ticket = ++generation;
      cancelSpeech();
      publish({ phase: 'finalizing', error: null });
      if (ticket !== generation || !matches(context)) return;
      try {
        const result = await repository.accept(final.candidate);
        if (ticket !== generation || !matches(context) || !snapshot.engine) {
          // A durable accept commits before its Promise resolves. Its receipt can be superseded
          // by navigation or reset without altering the already committed record.
          if (!persistence && result.ok && !result.duplicate) repository.discard(final.candidate.visit.id);
          return;
        }
        if (!result.ok) { publish({ phase: 'review', error: 'REPOSITORY_FAILED' }, false); return; }
        const receipt = result.receipt;
        const recordKey = persistence ? durableClinicalFingerprint(receipt.visit) : getRecordFingerprint(receipt.visit);
        if (receipt.storage !== (persistence ? 'localStorage' : 'memory') || receipt.sessionId !== context.sessionId
          || recordKey !== getRecordFingerprint(final.candidate.visit)
          || (persistence && (receipt.visit.status !== 'saved' || receipt.visit.savedAt !== receipt.finalizedAt
            || receipt.visit.syncStatus === 'not_queued'))
          || !isUTCInstant(receipt.finalizedAt)
          || Date.parse(receipt.finalizedAt) < Date.parse(final.candidate.acknowledgement.acknowledgedAt)) {
          publish({ phase: 'review', error: 'REPOSITORY_FAILED' }, false);
          return;
        }
        lastDraftKey = null;
        publish({
          phase: 'finalized', receipt: persistence ? receipt : { ...receipt, visit: final.candidate.visit },
          engine: freezeClone({ ...snapshot.engine, activePrompt: null, activeParseRequest: null }),
          editingField: null, error: null, persistenceError: null,
        });
      } catch {
        if (ticket === generation && matches(context)) publish({ phase: 'review', error: 'REPOSITORY_FAILED' }, false);
      }
    },
    returnToCapture(context) {
      if (!matches(context) || !snapshot.engine || !EDITABLE_PHASES.includes(snapshot.phase)) return false;
      generation += 1;
      cancelSpeech();
      publish({ engine: clearInteraction(snapshot.engine), phase: 'ready', editingField: null, error: null });
      return true;
    },
    suspend() {
      cancelSpeech();
      // Finalization owns its already validated transaction until it resolves;
      // discard/reset remain available to invalidate it explicitly.
      if (!snapshot.engine || snapshot.phase === 'finalizing' || snapshot.phase === 'finalized') return;
      generation += 1;
      let engine = clearInteraction(snapshot.engine, false);
      let phase: VisitWorkflowPhase = snapshot.phase;
      if (phase === 'processing') phase = snapshot.editingField ? processingReturnPhase : 'ready';
      if (phase === 'confirming') {
        const field = snapshot.engine.activePrompt?.field;
        if (field) engine = beginConfirmation(engine, field);
      } else if (snapshot.editingField && CORRECTION_PHASES.includes(phase)) {
        engine = beginTargetedParseRequest(engine, snapshot.editingField).state;
      }
      publish({ engine, phase, error: null });
    },
    discard() {
      abandonFinalization();
      generation += 1;
      cancelSpeech();
      if (persistence && snapshot.context && snapshot.phase !== 'finalized' && !persistence.discard(snapshot.context.draftId).ok) {
        failedDiscardOrReset('DISCARD_FAILED');
        return false;
      }
      if (pendingConsent !== 'unknown') pendingConsent = null;
      lastDraftKey = null;
      snapshot = initialSnapshot(snapshot.consent);
      publish({});
      return true;
    },
    reset() {
      abandonFinalization();
      generation += 1;
      cancelSpeech();
      if (persistence) {
        if (!persistence.reset().ok) {
          failedDiscardOrReset('RESET_FAILED');
          return false;
        }
      } else repository.clear();
      pendingConsent = null;
      lastDraftKey = null;
      snapshot = initialSnapshot();
      publish({});
      return true;
    },
    closeReceipt() {
      if (snapshot.phase !== 'finalized') return false;
      return controller.discard();
    },
  };
  return controller;
}
