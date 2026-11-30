import { interpretConfirmationResponse, type ConfirmationPrompt } from '../../domain/confirmation';
import { normalizeText } from '../../domain/language/normalize';
import type { VocabularySnapshot } from '../../domain/types';
import { MAX_RECOGNITION_HINTS, selectRecognitionHints } from '../../domain/vocabulary';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../services/speech/contracts';
import type { RecognitionErrorCode } from '../../services/speech/contracts';
import { restorePlaybackAudioSession, setBrowserAudioSessionType } from '../../services/speech/audioSession';
import { recordSpeechDiagnostic as diagnostic } from '../../services/speech/diagnostics';
import type { VisitSessionContext, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import type {
  AssistantCaptureOptions, ListeningContext, VoiceAvailability, VoiceCapture, VoiceCaptureDependencies, VoiceCaptureState,
} from './contracts';

/** One logical recording. It stays exposed after it settles, so the UI can explain the failure. */
type Current = {
  id: number;
  listening: ListeningContext;
  visit: VisitSessionContext;
  settled: boolean;
  permissionPending?: boolean;
  stoppedWhileConnecting?: boolean;
  hints: readonly string[];
  vocabulary?: VocabularySnapshot;
};

type StickyAvailability = 'permission-denied' | 'microphone-unavailable';

const ENDED_STATUSES: ReadonlySet<RecordingSnapshot['status']> = new Set(['completed', 'error', 'cancelled']);
const VISIT_SUMMARY_PHASES = ['ready', 'extracted', 'error'];
/** Explicit negatives; compared after the same normalization the domain applies to responses. */
const NEGATIVE_WORDS = new Set(['nahin', 'nahi', 'नहीं', 'नही', 'no'].map((word) => normalizeText(word)));
const HONORIFIC_WORDS = new Set(['ji', 'जी'].map((word) => normalizeText(word)));

function sameVisit(a: VisitSessionContext | null | undefined, b: VisitSessionContext | null | undefined): boolean {
  return !!a && !!b && a.draftId === b.draftId && a.beneficiaryId === b.beneficiaryId && a.sessionId === b.sessionId;
}

function wordsOf(text: string): string[] {
  return text.replace(/[.,!?।॥;:"'()]/g, ' ').split(/\s+/).filter(Boolean);
}

/** Remaining words after an explicit negative prefix (including "जी नहीं ..."), or null when there are none. */
function spokenCorrectionRemainder(text: string): string | null {
  const words = wordsOf(text);
  const [first, second, ...rest] = words;
  if (!first) return null;
  const normFirst = normalizeText(first);
  if (NEGATIVE_WORDS.has(normFirst)) {
    const tail = words.slice(1);
    return tail.length > 0 ? tail.join(' ') : null;
  }
  if (HONORIFIC_WORDS.has(normFirst) && second && NEGATIVE_WORDS.has(normalizeText(second)) && rest.length > 0) {
    return rest.join(' ');
  }
  return null;
}

function speechContextOf(listening: ListeningContext): string {
  switch (listening.kind) {
    case 'visit_summary': return 'visit_summary';
    case 'confirmation': return 'confirmation';
    case 'field_answer': return listening.origin.field;
  }
}

function cloneVocabularySnapshot(snapshot: VocabularySnapshot | undefined): VocabularySnapshot | undefined {
  if (!snapshot) return undefined;
  return Object.freeze({
    version: snapshot.version,
    scopeId: snapshot.scopeId,
    entries: Object.freeze(snapshot.entries.map((entry) => Object.freeze({
      ...entry,
      target: Object.freeze({ ...entry.target }),
    }))),
  });
}

function computeAssistantHints(
  vocabulary: VocabularySnapshot | undefined,
  explicitHints: readonly string[] | undefined,
): readonly string[] {
  const beneficiaryAliases = new Set(
    (vocabulary?.entries ?? [])
      .filter((entry) => entry.target.kind === 'beneficiary')
      .flatMap((entry) => [normalizeText(entry.alias), entry.normalizedAlias].filter(Boolean)),
  );
  const hints: string[] = [];
  const seen = new Set<string>();
  const pushHint = (raw: string) => {
    const trimmed = raw.trim().replace(/\s+/g, ' ');
    const norm = normalizeText(trimmed);
    if (!trimmed || !norm || beneficiaryAliases.has(norm) || seen.has(norm)) return;
    seen.add(norm);
    hints.push(trimmed);
  };
  for (const hint of selectRecognitionHints(vocabulary, 'assistant')) {
    pushHint(hint);
    if (hints.length >= MAX_RECOGNITION_HINTS) return Object.freeze(hints);
  }
  for (const hint of explicitHints ?? []) {
    pushHint(hint);
    if (hints.length >= MAX_RECOGNITION_HINTS) break;
  }
  return Object.freeze(hints);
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
  return (snapshot.phase === 'asking_missing' || snapshot.phase === 'correcting' || snapshot.phase === 'reviewing_optional')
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
  let assistant: {
    id: number;
    settled: boolean;
    permissionPending?: boolean;
    options: AssistantCaptureOptions;
    hints: readonly string[];
  } | null = null;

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
      diagnostic('permission-state', { status: 'granted' });
      clearPendingListeners();
      done.permissionPending = false;
      let started: boolean;
      const speechContext = speechContextOf(done.listening);
      const recOptions = {
        recordingId: createId(),
        isOnline,
        context: speechContext,
        ...(done.hints.length > 0 ? { hints: done.hints } : {}),
      };
      if (stream && recognizer.startWithStream) {
        started = recognizer.startWithStream(recOptions, onUpdate(id), stream);
      } else {
        stopStream(stream);
        started = recognizer.start(recOptions, onUpdate(id));
      }
      if (!started) {
        if (current?.id === id && !current.settled) {
          current = null;
          recording = null;
        }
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
    if (done.listening.kind === 'field_answer') {
      const ok = controller.failVoiceCorrection(done.listening.origin);
      if (!ok && (done.listening.origin.field === 'symptoms' || done.listening.origin.field === 'medicinesGiven')) {
        failures += 1;
      }
    } else failures += 1;
  }

  /** True only when the controller accepted the submission synchronously (it publishes 'processing' first). */
  function accepted(submit: () => Promise<void>): boolean {
    void submit();
    return controller.getSnapshot().phase === 'processing';
  }

  function routeFinal(done: Current, text: string) {
    const { listening } = done;
    if (listening.kind === 'visit_summary') {
      const latest = controller.getSnapshot();
      const existing = latest.transcriptInput.trim();
      const shouldAppend = latest.phase === 'ready'
        && latest.submittedTranscript.trim().length > 0
        && existing.length > 0
        && latest.appendTranscript !== false
        && !text.includes(existing);
      const summaryText = shouldAppend ? `${existing} ${text}` : text;
      const promise = controller.submitTranscript(summaryText, 'browser', done.visit, done.vocabulary);
      if (controller.getSnapshot().phase === 'processing') {
        void promise.then(() => {
          const after = controller.getSnapshot();
          if (!sameVisit(done.visit, after.context)) return;
          if (after.phase === 'error' && after.error === 'NO_INFORMATION') {
            failures += 1;
            notify();
          } else if (after.phase === 'extracted') {
            failures = 0;
            notify();
          }
        });
      }
      return;
    }
    if (listening.kind === 'field_answer') {
      if (accepted(() => controller.submitCorrection(text, 'browser', listening.origin, done.vocabulary))) failures = 0;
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
        if (accepted(() => controller.submitCorrection(remainder, 'browser', origin, done.vocabulary))) {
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
    if (snapshot.status === 'completed' && done.stoppedWhileConnecting) return;
    countFailure(done);
  }

  function onUpdate(id: number) {
    return (snapshot: RecordingSnapshot) => {
      // Cancelled, superseded or already settled recordings never reach the controller.
      if (!current || current.id !== id || current.settled) return;
      if (snapshot.status === 'listening' || snapshot.finalText.trim() || snapshot.interimText.trim()) {
        current.stoppedWhileConnecting = false;
      }
      recording = snapshot;
      if (!ENDED_STATUSES.has(snapshot.status)) {
        notify();
        return;
      }
      const done = current;
      done.settled = true;
      restorePlaybackAudioSession();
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

  function cancelAssistant() {
    const activeAssistant = assistant;
    if (!activeAssistant || activeAssistant.settled) {
      assistant = null;
      return;
    }
    activeAssistant.settled = true;
    assistant = null;
    if (activeAssistant.permissionPending) {
      permissionSequence += 1;
      clearPendingListeners();
    }
    recognizer.cancel();
    activeAssistant.options.onUpdate?.({
      recordingId: `assistant-${activeAssistant.id}`,
      status: 'cancelled',
      finalText: '',
      interimText: '',
      soundDetected: null,
      elapsedMs: 0,
      runCount: 0,
      endReason: 'cancelled',
      error: null,
    });
  }

  function startAssistant(options: AssistantCaptureOptions): boolean {
    if (!options.consentGranted || !capabilities().recognitionSupported || !isOnline() || sticky !== null) return false;
    if (recognizer.isActive() || (current !== null && !current.settled) || (assistant !== null && !assistant.settled)) return false;

    synthesis.cancel();
    // Speech leaves iOS in 'playback'; switch back before getUserMedia so capture is never refused or muted.
    setBrowserAudioSessionType('play-and-record');
    sessionSequence += 1;
    const id = sessionSequence;
    const capturedVocabulary = cloneVocabularySnapshot(deps.getVocabulary?.());
    const hints = computeAssistantHints(capturedVocabulary, options.hints);
    const session: NonNullable<typeof assistant> = { id, settled: false, permissionPending: false, options, hints };
    assistant = session;

    const handleSnapshot = (snapshot: RecordingSnapshot) => {
      if (assistant !== session || session.settled) return;
      options.onUpdate?.(snapshot);
      if (!ENDED_STATUSES.has(snapshot.status)) return;
      session.settled = true;
      if (assistant === session) assistant = null;
      restorePlaybackAudioSession();
      if (snapshot.error?.code === 'not-allowed') { sticky = 'permission-denied'; notify(); }
      if (snapshot.error?.code === 'audio-capture') { sticky = 'microphone-unavailable'; notify(); }
      if (snapshot.status === 'completed' && snapshot.finalText.trim()) {
        options.onFinal(snapshot.finalText.trim());
      }
    };

    const recOptions = {
      recordingId: createId(),
      isOnline,
      context: 'assistant',
      ...(hints.length > 0 ? { hints } : {}),
    };
    const hasPermissionApi = deps.requestMicrophone !== undefined
      || (typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia);
    if (!hasPermissionApi) {
      const started = recognizer.start(recOptions, handleSnapshot);
      if (!started && assistant === session) assistant = null;
      return started;
    }

    session.permissionPending = true;
    options.onUpdate?.({
      recordingId: `assistant-${id}`, status: 'connecting', finalText: '', interimText: '',
      soundDetected: null, elapsedMs: 0, runCount: 0, endReason: null, error: null,
    });
    const attempt = ++permissionSequence;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    let pendingRequest: Promise<Awaited<ReturnType<typeof requestMicrophone>>>;
    try { pendingRequest = requestMicrophone(); } catch (error) { pendingRequest = Promise.reject(error); }
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        reject(Object.assign(new Error('microphone permission timed out'), { name: 'PermissionTimeoutError' }));
      }, 15_000);
    });
    void Promise.race([pendingRequest, timeout]).then((stream) => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (assistant !== session || session.settled || attempt !== permissionSequence || timedOut || !options.consentGranted || !isOnline()) {
        stopStream(stream);
        return;
      }
      session.permissionPending = false;
      const started = stream && recognizer.startWithStream
        ? recognizer.startWithStream(recOptions, handleSnapshot, stream)
        : (stopStream(stream), recognizer.start(recOptions, handleSnapshot));
      if (!started && assistant === session) assistant = null;
    }, (error) => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (assistant !== session || session.settled || attempt !== permissionSequence) return;
      session.permissionPending = false;
      const failed = permissionFailure(error);
      handleSnapshot(failed);
    });
    void pendingRequest.then((stream) => {
      if (stream && (timedOut || attempt !== permissionSequence || assistant !== session || session.settled || !options.consentGranted || !isOnline())) {
        stopStream(stream);
      }
    }, () => undefined);
    return true;
  }

  function cancel() {
    synthesis.cancel();
    cancelAssistant();
    cancelRecording();
  }

  function speak(options: Parameters<SpeechSynthesisProvider['speak']>[0]) {
    if (assistant && !assistant.settled) cancelAssistant();
    if (current && !current.settled) cancelRecording();
    return synthesis.speak(options);
  }

  function unlockSpeech() {
    synthesis.unlock?.();
  }

  controller.subscribe(() => {
    if (!current || current.settled) return;
    if (current.permissionPending) {
      if (!pendingStillValid(current)) invalidatePermission();
      return;
    }
    if (controller.getSnapshot().consent !== 'granted') cancelRecording();
  });

  function start(context: ListeningContext): boolean {
    if (availability() !== 'available') return false;
    if (assistant && !assistant.settled) cancelAssistant();
    const snapshot = controller.getSnapshot();
    const visit = snapshot.context;
    if (!visit || recognizer.isActive() || (current !== null && !current.settled) || !isStillCurrent(context, snapshot)) return false;

    synthesis.cancel();
    // Speech leaves iOS in 'playback'; switch back before getUserMedia so capture is never refused or muted.
    setBrowserAudioSessionType('play-and-record');
    const target = targetOf(context, visit);
    if (target !== failureTarget) {
      failureTarget = target;
      failures = 0;
    }
    recoveredText = null;
    recoveredVisit = null;
    recoveredContext = null;
    recording = null;
    sessionSequence += 1;
    const id = sessionSequence;
    const capturedVocabulary = cloneVocabularySnapshot(deps.getVocabulary?.());
    const speechContext = speechContextOf(context);
    const hints = Object.freeze(selectRecognitionHints(capturedVocabulary, speechContext));
    current = { id, listening: context, visit, settled: false, hints, vocabulary: capturedVocabulary };
    const hasPermissionApi = deps.requestMicrophone !== undefined
      || (typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia);
    if (!hasPermissionApi) {
      notify();
      const started = recognizer.start(
        { recordingId: createId(), isOnline, context: speechContext, ...(hints.length > 0 ? { hints } : {}) },
        onUpdate(id),
      );
      if (!started) {
        if (current?.id === id && !current.settled) {
          current = null;
          recording = null;
        }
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
      else {
        if (current && recording?.status === 'connecting' && !recording.finalText && !recording.interimText) {
          current.stoppedWhileConnecting = true;
        }
        recognizer.stop();
      }
    },
    cancel,
    startAssistant,
    stopAssistant() {
      if (assistant?.permissionPending) cancelAssistant();
      else if (assistant && !assistant.settled) recognizer.stop();
    },
    cancelAssistant,
    isBusy: () => recognizer.isActive() || (current !== null && !current.settled) || (assistant !== null && !assistant.settled),
    speak,
    unlockSpeech,
    clearRecovered() {
      // Clears the offered text and the settled recording's context; an active recording is untouched.
      const settledContext = current?.settled === true;
      if (recoveredText === null && recoveredContext === null && !settledContext) return;
      recoveredText = null;
      recoveredVisit = null;
      recoveredContext = null;
      if (settledContext) current = null;
      notify();
    },
  };
}
