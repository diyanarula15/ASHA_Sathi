import { interpretConfirmationResponse, type ConfirmationPrompt } from '../../domain/confirmation';
import { normalizeText } from '../../domain/language/normalize';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../services/speech/contracts';
import type { VisitSessionContext, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import type {
  ListeningContext, VoiceAvailability, VoiceCapture, VoiceCaptureDependencies, VoiceCaptureState,
} from './contracts';

/** One logical recording. It stays exposed after it settles, so the UI can explain the failure. */
type Current = {
  id: number;
  listening: ListeningContext;
  visit: VisitSessionContext;
  settled: boolean;
};

type StickyAvailability = 'permission-denied' | 'microphone-unavailable';

const ENDED_STATUSES: ReadonlySet<RecordingSnapshot['status']> = new Set(['completed', 'error', 'cancelled']);
const VISIT_SUMMARY_PHASES = ['ready', 'extracted', 'error'];
/** Explicit negatives; compared after the same normalization the domain applies to responses. */
const NEGATIVE_WORDS = new Set(['nahin', 'nahi', 'नहीं', 'नही', 'no'].map((word) => normalizeText(word)));

function sameVisit(a: VisitSessionContext | null | undefined, b: VisitSessionContext | null | undefined): boolean {
  return !!a && !!b && a.draftId === b.draftId && a.beneficiaryId === b.beneficiaryId && a.sessionId === b.sessionId;
}

function wordsOf(text: string): string[] {
  return text.replace(/[.,!?।॥;:"'()]/g, ' ').split(/\s+/).filter(Boolean);
}

/** Remaining words after an explicit negative first word, or null when there are none. */
function spokenCorrectionRemainder(text: string): string | null {
  const [first, ...rest] = wordsOf(text);
  if (!first || rest.length === 0 || !NEGATIVE_WORDS.has(normalizeText(first))) return null;
  return rest.join(' ');
}

/** Failure counts are scoped to one visit draft, so a failure never carries over to another patient. */
function targetOf(context: ListeningContext, visit: VisitSessionContext): string {
  const scope = visit.sessionId;
  switch (context.kind) {
    case 'visit_summary': return `visit_summary:${scope}`;
    case 'confirmation': return `confirmation:${scope}:${context.prompt.promptId}`;
    case 'field_answer': return `field:${scope}:${context.origin.field}:${context.origin.fieldVersion}`;
  }
}

/** Whether the controller still offers exactly the target the recording was started for. */
function isStillCurrent(context: ListeningContext, snapshot: VisitWorkflowSnapshot): boolean {
  if (context.kind === 'visit_summary') return VISIT_SUMMARY_PHASES.includes(snapshot.phase);
  const engine = snapshot.engine;
  if (!engine) return false;
  if (context.kind === 'confirmation') {
    return snapshot.phase === 'confirming' && engine.activePrompt?.promptId === context.prompt.promptId;
  }
  const active = engine.activeParseRequest;
  return (snapshot.phase === 'asking_missing' || snapshot.phase === 'correcting')
    && active?.kind === 'targeted'
    && active.origin.requestId === context.origin.requestId
    && active.origin.fieldVersion === context.origin.fieldVersion;
}

function heardOf(snapshot: RecordingSnapshot | null): string | null {
  const heard = [snapshot?.finalText ?? '', snapshot?.interimText ?? ''].map((text) => text.trim()).filter(Boolean).join(' ');
  return heard || null;
}

function sameState(a: VoiceCaptureState, b: VoiceCaptureState): boolean {
  return a.availability === b.availability && a.recording === b.recording && a.listening === b.listening
    && a.visit === b.visit && a.failures === b.failures && a.recoveredText === b.recoveredText;
}

/**
 * Owns one logical recording at a time. The controller stays the only authority for clinical
 * state: this module routes final text into existing actions and never parses or confirms itself.
 */
export function createVoiceCapture(deps: VoiceCaptureDependencies): VoiceCapture {
  const { recognizer, synthesis, controller, isOnline, capabilities } = deps;
  const createId = deps.createId ?? (() => crypto.randomUUID());
  const listeners = new Set<() => void>();
  let recording: RecordingSnapshot | null = null;
  let current: Current | null = null;
  let sessionSequence = 0;
  let failures = 0;
  let failureTarget: string | null = null;
  let recoveredText: string | null = null;
  /** The visit the recovered text was heard for; it is offered only while that visit is current. */
  let recoveredVisit: VisitSessionContext | null = null;
  let sticky: StickyAvailability | null = null;
  let cached: VoiceCaptureState | null = null;

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  function availability(): VoiceAvailability {
    if (!capabilities().recognitionSupported) return 'unsupported';
    if (!isOnline()) return 'offline';
    if (controller.getSnapshot().consent !== 'granted') return 'no-consent';
    return sticky ?? 'available';
  }

  function countFailure(done: Current) {
    if (done.listening.kind === 'field_answer') controller.failVoiceCorrection(done.listening.origin);
    else failures += 1;
  }

  /** True only when the controller accepted the submission synchronously (it publishes 'processing' first). */
  function accepted(submit: () => Promise<void>): boolean {
    void submit();
    return controller.getSnapshot().phase === 'processing';
  }

  function routeFinal(done: Current, text: string) {
    const { listening } = done;
    if (listening.kind === 'visit_summary') {
      if (accepted(() => controller.submitTranscript(text, 'browser', done.visit))) failures = 0;
      return;
    }
    if (listening.kind === 'field_answer') {
      if (accepted(() => controller.submitCorrection(text, 'browser', listening.origin))) failures = 0;
      return;
    }
    // Confirmation: the domain rejects a stale prompt, so a late answer can never confirm a changed value.
    const prompt: ConfirmationPrompt = listening.prompt;
    const interpreted = interpretConfirmationResponse(text);
    if (interpreted === 'yes' || interpreted === 'no') {
      if (controller.confirm({ ...prompt, response: text })) failures = 0;
      return;
    }
    const remainder = spokenCorrectionRemainder(text);
    if (remainder !== null && controller.confirm({ ...prompt, response: 'nahin' })) {
      const active = controller.getSnapshot().engine?.activeParseRequest;
      if (active?.kind === 'targeted' && active.origin.field === prompt.field) {
        const origin = active.origin;
        if (accepted(() => controller.submitCorrection(remainder, 'browser', origin))) {
          failures = 0;
          return;
        }
      }
    }
    countFailure(done);
  }

  function settle(done: Current, snapshot: RecordingSnapshot) {
    const code = snapshot.error?.code;
    if (code === 'not-allowed') sticky = 'permission-denied';
    if (code === 'audio-capture') sticky = 'microphone-unavailable';
    // Device-level failures stay sticky even if the visit has moved on; everything else is dropped silently.
    const workflow = controller.getSnapshot();
    if (!sameVisit(done.visit, workflow.context) || !isStillCurrent(done.listening, workflow)) {
      // Dropped silently: a recording for another visit must not stay exposed as the current context.
      if (current === done) current = null;
      return;
    }

    const finalText = snapshot.finalText.trim();
    const interimText = snapshot.interimText.trim();
    if (snapshot.status === 'error' || interimText) {
      const combined = [finalText, interimText].filter(Boolean).join(' ');
      if (combined) { recoveredText = combined; recoveredVisit = done.visit; }
      if ((!finalText || snapshot.status === 'error') && code !== 'not-allowed' && code !== 'audio-capture') countFailure(done);
      return;
    }
    if (finalText) {
      routeFinal(done, finalText);
      return;
    }
    countFailure(done);
  }

  function onUpdate(id: number) {
    return (snapshot: RecordingSnapshot) => {
      // Cancelled, superseded or already settled recordings never reach the controller.
      if (!current || current.id !== id || current.settled) return;
      recording = snapshot;
      if (!ENDED_STATUSES.has(snapshot.status)) {
        notify();
        return;
      }
      const done = current;
      done.settled = true;
      if (snapshot.status !== 'cancelled') settle(done, snapshot);
      notify();
    };
  }

  function cancelRecording() {
    const live = current;
    if (live?.settled && recoveredText) return;
    const wasActive = live !== null && !live.settled;
    // Read the heard text first: the recognizer may report 'cancelled' synchronously inside cancel().
    const heard = wasActive ? heardOf(recording) : null;
    current = null;
    recognizer.cancel();
    if (!live) return;
    if (wasActive && recording) recording = { ...recording, status: 'cancelled', endReason: 'cancelled' };
    // Heard text is kept for explicit typed recovery only; it is never submitted.
    if (heard) {
      recoveredText = heard;
      recoveredVisit = live.visit;
    }
    notify();
  }

  function cancel() {
    synthesis.cancel();
    cancelRecording();
  }

  function speak(options: Parameters<SpeechSynthesisProvider['speak']>[0]) {
    if (current && !current.settled) cancelRecording();
    return synthesis.speak(options);
  }

  function start(context: ListeningContext): boolean {
    if (availability() !== 'available') return false;
    const snapshot = controller.getSnapshot();
    const visit = snapshot.context;
    if (!visit || recognizer.isActive() || !isStillCurrent(context, snapshot)) return false;

    synthesis.cancel();
    const target = targetOf(context, visit);
    if (target !== failureTarget) {
      failureTarget = target;
      failures = 0;
    }
    recoveredText = null;
    recoveredVisit = null;
    recording = null;
    sessionSequence += 1;
    const id = sessionSequence;
    current = { id, listening: context, visit, settled: false };
    notify();
    const started = recognizer.start({ recordingId: createId(), isOnline }, onUpdate(id));
    if (!started) {
      if (current?.id === id && !current.settled) current = null;
      notify();
      return false;
    }
    notify();
    return true;
  }

  return {
    getState(): VoiceCaptureState {
      const workflow = controller.getSnapshot();
      const visible = current && sameVisit(current.visit, workflow.context) ? current : null;
      const offered = recoveredText !== null && sameVisit(recoveredVisit, workflow.context)
        ? recoveredText : null;
      const field = visible?.listening.kind === 'field_answer' ? visible.listening.origin.field : null;
      const fieldFailures = field === 'bp' || field === 'monthsPregnant' || field === 'followUpDate'
        ? workflow.correctionAttempts[field] : null;
      const next: VoiceCaptureState = {
        availability: availability(),
        recording,
        listening: visible?.listening ?? null,
        visit: visible?.visit ?? null,
        failures: fieldFailures ?? failures,
        recoveredText: offered,
      };
      if (cached && sameState(cached, next)) return cached;
      cached = next;
      return next;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start,
    stop() {
      recognizer.stop();
    },
    cancel,
    speak,
    clearRecovered() {
      // Clears the offered text and the settled recording's context; an active recording is untouched.
      const settledContext = current?.settled === true;
      if (recoveredText === null && !settledContext) return;
      recoveredText = null;
      recoveredVisit = null;
      if (settledContext) current = null;
      notify();
    },
  };
}
