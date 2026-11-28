import { interpretConfirmationResponse, type ConfirmationPrompt } from '../../domain/confirmation';
import { normalizeText } from '../../domain/language/normalize';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../services/speech/contracts';
import type { RecognitionErrorCode } from '../../services/speech/contracts';
import { recordSpeechDiagnostic as diagnostic } from '../../services/speech/diagnostics';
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
  permissionPending?: boolean;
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
    && a.visit === b.visit && a.failures === b.failures && a.recoveredText === b.recoveredText && a.recoveredContext === b.recoveredContext;
}

/**
 * Owns one logical recording at a time. The controller stays the only authority for clinical
 * state: this module routes final text into existing actions and never parses or confirms itself.
 */
export function createVoiceCapture(deps: VoiceCaptureDependencies): VoiceCapture {
  const { recognizer, synthesis, controller, isOnline, capabilities } = deps;
  const requestMicrophone = deps.requestMicrophone ?? (() => {
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    return mediaDevices?.getUserMedia
      ? mediaDevices.getUserMedia({ audio: true })
      : Promise.resolve(null);
  });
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
  let recoveredContext: ListeningContext | null = null;
  let sticky: StickyAvailability | null = null;
  let cached: VoiceCaptureState | null = null;
  let permissionSequence = 0;
  let permissionTimer: ReturnType<typeof setTimeout> | null = null;
  let removePendingListeners: (() => void) | null = null;
  const stoppedStreams = new WeakSet<object>();

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  function clearPendingListeners() {
    if (permissionTimer !== null) clearTimeout(permissionTimer);
    permissionTimer = null;
    removePendingListeners?.();
    removePendingListeners = null;
  }

  function stopStream(stream: { getTracks(): Array<{ stop(): void }> } | null): void {
    if (!stream || stoppedStreams.has(stream)) return;
    stoppedStreams.add(stream);
    stream.getTracks().forEach((track) => track.stop());
  }

  function invalidatePermission() {
    permissionSequence += 1;
    clearPendingListeners();
    if (current?.permissionPending) {
      current = null;
      recording = { recordingId: '', status: 'cancelled', finalText: '', interimText: '', soundDetected: null,
        elapsedMs: 0, runCount: 0, endReason: 'cancelled', error: null };
      notify();
    }
  }

  function permissionFailure(error: unknown): RecordingSnapshot {
    const name = error instanceof Error ? error.name : '';
    const code: RecognitionErrorCode =
      name === 'NotAllowedError' || name === 'SecurityError' ? 'not-allowed'
        : name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'NotReadableError'
          || name === 'TrackStartError' || name === 'AbortError' ? 'audio-capture'
          : name === 'PermissionTimeoutError' ? 'connection-timeout'
            : name === 'InsecureContextError' ? 'insecure-context' : 'start-failed';
    return { recordingId: current ? `permission-${current.id}` : '', status: 'error', finalText: '', interimText: '',
      soundDetected: null, elapsedMs: 0, runCount: 0, endReason: 'error', error: { code, recoverable: true } };
  }

  function pendingStillValid(done: Current): boolean {
    const workflow = controller.getSnapshot();
    return current === done && !done.settled && sameVisit(done.visit, workflow.context)
      && isStillCurrent(done.listening, workflow) && workflow.consent === 'granted'
      && capabilities().recognitionSupported && isOnline();
  }

  async function startAfterPermission(done: Current, id: number) {
    const browserRequest = deps.requestMicrophone === undefined
      && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
    if (browserRequest && typeof window !== 'undefined' && window.isSecureContext === false) {
      if (current === done) {
        done.permissionPending = false;
        const failed = permissionFailure(Object.assign(new Error('insecure context'), { name: 'InsecureContextError' }));
        recording = failed;
        onUpdate(id)(failed);
      }
      return;
    }

    const attempt = ++permissionSequence;
    diagnostic('permission-state', { status: 'prompt' });
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    let pendingRequest: Promise<Awaited<ReturnType<typeof requestMicrophone>>>;
    try {
      pendingRequest = requestMicrophone();
    } catch (error) {
      pendingRequest = Promise.reject(error);
    }
    // Stop streams that resolve after cancellation, a hidden page, or the permission timeout.
    void pendingRequest.then((stream) => {
      if (stream && (attempt !== permissionSequence || timedOut || !pendingStillValid(done))) {
        stopStream(stream);
      }
    }, () => undefined);
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = permissionTimer = setTimeout(() => {
        timedOut = true;
        reject(Object.assign(new Error('microphone permission timed out'), { name: 'PermissionTimeoutError' }));
      }, 15_000);
    });
    try {
      const stream = await Promise.race([pendingRequest, timeout]);
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (permissionTimer === timeoutId) permissionTimer = null;
      if (attempt !== permissionSequence || !pendingStillValid(done)) {
        stopStream(stream);
        if (current === done) invalidatePermission();
        return;
      }
      stopStream(stream);
      diagnostic('permission-state', { status: 'granted' });
      clearPendingListeners();
      done.permissionPending = false;
      const started = recognizer.start({ recordingId: createId(), isOnline }, onUpdate(id));
      if (!started) {
        if (current?.id === id && !current.settled) current = null;
        notify();
        return;
      }
      notify();
    } catch (error) {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (permissionTimer === timeoutId) permissionTimer = null;
      if (attempt !== permissionSequence || !pendingStillValid(done)) {
        if (current === done) invalidatePermission();
        return;
      }
      clearPendingListeners();
      done.permissionPending = false;
      const failed = permissionFailure(error);
      diagnostic('permission-state', { status: failed.error?.code === 'not-allowed' ? 'denied' : 'unavailable',
        exceptionName: error instanceof Error ? error.name : 'Error' });
      recording = failed;
      onUpdate(id)(failed);
    }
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
      if (combined) { recoveredText = combined; recoveredVisit = done.visit; recoveredContext = done.listening; }
      const initializationFailure = code === 'connection-timeout' || code === 'service-not-ready'
        || code === 'insecure-context' || code === 'service-not-allowed' || code === 'start-failed';
      if ((!finalText || snapshot.status === 'error') && code !== 'not-allowed' && code !== 'audio-capture'
        && !initializationFailure) countFailure(done);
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
    if (live?.permissionPending) {
      permissionSequence += 1;
      clearPendingListeners();
    }
    current = null;
    recognizer.cancel();
    if (!live) return;
    if (wasActive && recording) recording = { ...recording, status: 'cancelled', endReason: 'cancelled' };
    // Heard text is kept for explicit typed recovery only; it is never submitted.
    if (heard) {
      recoveredText = heard;
      recoveredVisit = live.visit;
      recoveredContext = live.listening;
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

  controller.subscribe(() => {
    if (current?.permissionPending && !pendingStillValid(current)) invalidatePermission();
  });

  function start(context: ListeningContext): boolean {
    if (availability() !== 'available') return false;
    const snapshot = controller.getSnapshot();
    const visit = snapshot.context;
    if (!visit || recognizer.isActive() || (current !== null && !current.settled) || !isStillCurrent(context, snapshot)) return false;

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
    const hasPermissionApi = deps.requestMicrophone !== undefined
      || (typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia);
    if (!hasPermissionApi) {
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
    current.permissionPending = true;
    recording = { recordingId: `permission-${id}`, status: 'connecting', finalText: '', interimText: '',
      soundDetected: null, elapsedMs: 0, runCount: 0, endReason: null, error: null };
    const onHidden = () => {
      if (typeof document !== 'undefined' && (document.visibilityState === 'hidden' || document.hidden)) invalidatePermission();
    };
    const onPageHide = () => invalidatePermission();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHidden);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);
    removePendingListeners = () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHidden);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
    };
    const pending = current;
    if (pending) void startAfterPermission(pending, id);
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
        recoveredContext: offered ? recoveredContext : null,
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
      if (current?.permissionPending) invalidatePermission();
      else recognizer.stop();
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
