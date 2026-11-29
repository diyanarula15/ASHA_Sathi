import { RECOGNITION_LIMITS } from './contracts';
import { recordSpeechDiagnostic as diagnostic } from './diagnostics';
import { applyMedicalPhrases } from './context';
import type {
  LiveRecognizer, RecognitionErrorCode, RecordingEndReason, RecordingSnapshot, RecordingStatus,
} from './contracts';

/* ---------- Browser surface (structural subset of the Web Speech API) ---------- */

export interface BrowserRecognitionAlternativeLike {
  readonly transcript: string;
}

export type BrowserRecognitionResultLike = ArrayLike<BrowserRecognitionAlternativeLike> & {
  readonly isFinal: boolean;
};

export interface BrowserRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<BrowserRecognitionResultLike>;
}

export interface BrowserRecognitionErrorEventLike {
  readonly error: string;
}

export interface BrowserRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onsoundstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onsoundend: (() => void) | null;
  onaudioend: (() => void) | null;
  onnomatch: (() => void) | null;
  onresult: ((event: BrowserRecognitionEventLike) => void) | null;
  onerror: ((event: BrowserRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type BrowserRecognitionConstructor = new () => BrowserRecognitionLike;

export interface BrowserRecognizerDeps {
  Recognition?: BrowserRecognitionConstructor;
  now?: () => number;
}

/* ---------- Internal state ---------- */

type TimerKey = 'max' | 'connection' | 'noSpeech' | 'silence' | 'restart' | 'grace';
const ALL_TIMERS: readonly TimerKey[] = ['max', 'connection', 'noSpeech', 'silence', 'restart', 'grace'];
const RUN_TIMER_KEYS: readonly TimerKey[] = ['max', 'connection', 'noSpeech', 'silence', 'restart'];

/** Errors after which the browser will not succeed on a retry. */
const FATAL_CODES = new Set<string>([
  'not-allowed', 'audio-capture', 'service-not-allowed', 'language-not-supported',
]);
const KNOWN_BROWSER_CODES = new Set<string>([...FATAL_CODES, 'network', 'aborted']);

interface RunState {
  readonly id: number;
  readonly recognition: BrowserRecognitionLike;
  readonly startedAt: number;
  hadResult: boolean;
  noSpeech: boolean;
  ended: boolean;
  pendingInterim: Map<number, string>;
  audioReady: boolean;
  hintsApplied: boolean;
  localApplied: boolean;
}

type LocalAvailability = 'pending' | 'available' | 'unavailable';
type ProbeableRecognitionConstructor = BrowserRecognitionConstructor & {
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
};

interface Session {
  readonly recordingId: string;
  readonly isOnline: () => boolean;
  readonly onUpdate: (snapshot: RecordingSnapshot) => void;
  readonly ctor: BrowserRecognitionConstructor | null;
  readonly context?: string;
  readonly hints?: readonly string[];
  readonly startedAt: number;
  status: RecordingStatus;
  segments: string[];
  alternatives: Array<{ run: number; resultIndex: number; texts: string[] }>;
  hintsDisabled: boolean;
  localDisabled: boolean;
  seen: Set<string>;
  interimText: string;
  /** Unresolved text from ended browser runs, retained for typed recovery. */
  previousInterim: string[];
  soundDetected: boolean | null;
  endReason: RecordingEndReason | null;
  error: { code: RecognitionErrorCode; recoverable: boolean } | null;
  runCount: number;
  run: RunState | null;
  restarts: number;
  immediateFailures: number;
  browserNoSpeechEnds: number;
  lastSpeechAt: number | null;
  speechActive: boolean;
  timers: Partial<Record<TimerKey, ReturnType<typeof setTimeout>>>;
  tick: ReturnType<typeof setInterval> | null;
}

function defaultRecognition(): BrowserRecognitionConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  const scope = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  const candidate = typeof scope.SpeechRecognition === 'function'
    ? scope.SpeechRecognition
    : scope.webkitSpeechRecognition;
  return typeof candidate === 'function' ? candidate as BrowserRecognitionConstructor : undefined;
}

/**
 * One logical recording session over several short browser recognition runs.
 * Transcript text is held only in memory and never logged.
 */
export function createBrowserRecognizer(deps: BrowserRecognizerDeps = {}): LiveRecognizer {
  const now = deps.now ?? (() => Date.now());
  const limits = RECOGNITION_LIMITS;
  const localAvailability = new WeakMap<BrowserRecognitionConstructor, LocalAvailability>();
  let active: Session | null = null;

  function probeLocalAvailability(ctor: BrowserRecognitionConstructor): void {
    if (localAvailability.has(ctor)) return;
    const available = (ctor as ProbeableRecognitionConstructor).available;
    if (typeof available !== 'function') return;
    localAvailability.set(ctor, 'pending');
    try {
      void Promise.resolve(available.call(ctor, { langs: ['hi-IN'], processLocally: true }))
        .then((status) => {
          localAvailability.set(ctor, status === 'available' ? 'available' : 'unavailable');
        })
        .catch(() => {
          localAvailability.set(ctor, 'unavailable');
        });
    } catch {
      localAvailability.set(ctor, 'unavailable');
    }
  }

  function retryWithoutEnhancement(s: Session, run: RunState): void {
    clearTimers(s, ['connection', 'noSpeech']);
    detachRun(run);
    s.run = null;
    try { run.recognition.abort(); } catch { /* Already ended. */ }
    // Retry immediately without the optional enhancement, preserving session bounds/text.
    s.timers.restart = setTimeout(() => { delete s.timers.restart; restart(s); }, 0);
  }

  function snapshotOf(s: Session): RecordingSnapshot {
    return {
      recordingId: s.recordingId,
      status: s.status,
      finalText: s.segments.join(' '),
      interimText: s.interimText,
      soundDetected: s.soundDetected,
      elapsedMs: Math.max(0, now() - s.startedAt),
      runCount: s.runCount,
      endReason: s.endReason,
      error: s.error,
      alternatives: s.alternatives.map((segment) => ({ ...segment, texts: [...segment.texts] })),
    };
  }

  function emit(s: Session): void {
    s.onUpdate(snapshotOf(s));
  }

  function online(s: Session): boolean {
    try {
      return Boolean(s.isOnline());
    } catch {
      return false;
    }
  }

  function clearTimers(s: Session, keys: readonly TimerKey[]): void {
    for (const key of keys) {
      const handle = s.timers[key];
      if (handle !== undefined) clearTimeout(handle);
      delete s.timers[key];
    }
  }

  function detachRun(run: RunState): void {
    run.ended = true;
    const rec = run.recognition;
    rec.onstart = null;
    rec.onaudiostart = null;
    rec.onsoundstart = null;
    rec.onspeechstart = null;
    rec.onspeechend = null;
    rec.onsoundend = null;
    rec.onaudioend = null;
    rec.onnomatch = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
  }

  /** Releases timers, the sampling interval and the current browser run. */
  function teardown(s: Session): void {
    clearTimers(s, ALL_TIMERS);
    if (s.tick !== null) {
      clearInterval(s.tick);
      s.tick = null;
    }
    const run = s.run;
    s.run = null;
    if (run) {
      detachRun(run);
      try {
        run.recognition.abort();
      } catch {
        /* the browser run has already ended */
      }
    }
  }

  function finish(
    s: Session,
    status: 'completed' | 'error',
    endReason: RecordingEndReason | null,
    error: Session['error'],
  ): void {
    if (active !== s) return;
    active = null;
    teardown(s);
    s.status = status;
    s.endReason = endReason;
    s.error = error;
    // Terminal snapshots keep the unfinalized interim for editing; it never reaches finalText.
    s.interimText = [...s.previousInterim, s.interimText].filter(Boolean).join(' ');
    s.soundDetected = null;
    s.speechActive = false;
    emit(s);
  }

  function fail(
    s: Session,
    code: RecognitionErrorCode,
    recoverable: boolean,
    endReason: RecordingEndReason = 'error',
  ): void {
    finish(s, 'error', endReason, { code, recoverable });
  }

  /** Each browser callback must belong to the current run of a session that is still active. */
  function isCurrentRun(s: Session, run: RunState): boolean {
    return active === s && s.run === run && !run.ended;
  }

  function acceptRunEvent(s: Session, run: RunState): boolean {
    if (!isCurrentRun(s, run)) return false;
    if (!online(s)) {
      fail(s, 'offline', true);
      return false;
    }
    return true;
  }

  function markSpeech(s: Session): void {
    s.lastSpeechAt = now();
    clearTimers(s, ['noSpeech']);
  }

  /** Silence is measured from the last result or speech event, never while speech is active. */
  function armSilence(s: Session): void {
    clearTimers(s, ['silence']);
    if (s.lastSpeechAt === null || s.speechActive || s.status === 'stopping') return;
    const remaining = Math.max(0, limits.silenceMs - (now() - s.lastSpeechAt));
    if (remaining === 0) {
      requestStop(s, 'silence');
      return;
    }
    s.timers.silence = setTimeout(() => {
      delete s.timers.silence;
      if (!s.speechActive) requestStop(s, 'silence');
    }, remaining);
  }

  /** Graceful stop: no restart, accept final results for stopGraceMs, then complete. */
  function requestStop(s: Session, reason: RecordingEndReason): void {
    if (active !== s || s.status === 'stopping') return;
    s.status = 'stopping';
    diagnostic('stop-called', { run: s.runCount, status: 'stopping' });
    s.endReason = reason;
    clearTimers(s, RUN_TIMER_KEYS);
    if (!s.run) {
      finish(s, 'completed', reason, null);
      return;
    }
    s.timers.grace = setTimeout(() => {
      diagnostic('stop-timeout', { run: s.runCount });
      finish(s, 'completed', s.endReason, null);
    }, limits.stopGraceMs);
    emit(s);
    const run = s.run;
    if (active !== s || !run) return;
    try {
      run.recognition.stop();
      diagnostic('stop-returned', { run: run.id });
    } catch (error) {
      diagnostic('stop-threw', { run: run.id, exceptionName: error instanceof Error ? error.name : 'Error' });
      /* the grace timer still completes the session */
    }
  }

  function bindHandlers(s: Session, run: RunState): void {
    const rec = run.recognition;
    const live = (): boolean => acceptRunEvent(s, run);

    rec.onstart = () => {
      if (!live()) return;
      diagnostic('onstart', { run: run.id });
      // Service startup does not prove that a microphone has begun capturing audio.
    };
    rec.onaudiostart = () => {
      if (!live() || s.status === 'stopping' || run.audioReady) return;
      diagnostic('onaudiostart', { run: run.id });
      run.audioReady = true;
      clearTimers(s, ['connection']);
      s.status = 'listening';
      if (s.lastSpeechAt === null) {
        s.timers.noSpeech = setTimeout(() => {
          delete s.timers.noSpeech;
          if (!isCurrentRun(s, run) || s.status === 'stopping' || s.lastSpeechAt !== null) return;
          diagnostic('no-speech-timeout', { run: run.id });
          fail(s, 'no-speech', true, 'no-speech');
        }, limits.noSpeechMs);
      }
      emit(s);
    };

    rec.onsoundstart = (): void => {
      if (!live()) return;
      diagnostic('onsoundstart', { run: run.id });
      s.soundDetected = true;
      emit(s);
    };
    rec.onspeechstart = (): void => {
      if (!live()) return;
      diagnostic('onspeechstart', { run: run.id });
      s.browserNoSpeechEnds = 0;
      markSpeech(s);
      s.speechActive = true;
      clearTimers(s, ['silence']);
      s.soundDetected = true;
      emit(s);
    };
    rec.onspeechend = (): void => {
      if (!live()) return;
      diagnostic('onspeechend', { run: run.id });
      markSpeech(s);
      s.speechActive = false;
      s.soundDetected = false;
      armSilence(s);
      emit(s);
    };
    rec.onsoundend = (): void => {
      if (!live()) return;
      diagnostic('onsoundend', { run: run.id });
      s.soundDetected = false;
      emit(s);
    };
    rec.onaudioend = (): void => {
      if (live()) diagnostic('onaudioend', { run: run.id });
    };
    rec.onnomatch = (): void => {
      live();
    };

    rec.onresult = (event): void => {
      // Record text before the connectivity check: a final delivered as the link drops is kept for recovery.
      if (!isCurrentRun(s, run)) return;
      diagnostic('onresult', { run: run.id });
      let appendedFinal = false;
      let clearedByEmptyFinal = false;
      const results = event.results;
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        if (!result) continue;
        const text = (result[0]?.transcript ?? '').trim();
        if (result.isFinal) {
          // Keyed by run and result index, never by text: users may repeat words on purpose.
          const key = `${run.id}:${index}`;
          if (text && !s.seen.has(key)) {
            s.seen.add(key);
            s.segments.push(text);
            appendedFinal = true;
            const texts = Array.from({ length: Math.min(result.length, 3) }, (_, alternative) => result[alternative]?.transcript ?? '').filter(Boolean);
            s.alternatives.push({ run: run.id, resultIndex: index, texts });
            if (s.alternatives.length > 100) s.alternatives.shift();
          }
          if (!text && run.pendingInterim.has(index)) clearedByEmptyFinal = true;
          run.pendingInterim.delete(index);
        } else if (text) {
          run.pendingInterim.set(index, text);
        } else {
          run.pendingInterim.delete(index);
        }
      }
      const interimText = [...run.pendingInterim.values()].join(' ');
      if (appendedFinal || (interimText !== s.interimText && !(clearedByEmptyFinal && interimText === ''))) {
        run.hadResult = true;
        s.browserNoSpeechEnds = 0;
        markSpeech(s);
        s.interimText = interimText;
      }
      if (!online(s)) {
        fail(s, 'offline', true);
        return;
      }
      armSilence(s);
      emit(s);
    };

    rec.onerror = (event): void => {
      if (!live()) return;
      const raw = event.error;
      diagnostic('onerror', { run: run.id, code: raw });
      if (raw === 'phrases-not-supported' && run.hintsApplied && !s.hintsDisabled && s.status !== 'stopping') {
        s.hintsDisabled = true;
        retryWithoutEnhancement(s, run);
        return;
      }
      if (
        run.localApplied
        && !s.localDisabled
        && (raw === 'language-not-supported' || raw === 'service-not-allowed')
        && s.status !== 'stopping'
      ) {
        s.localDisabled = true;
        retryWithoutEnhancement(s, run);
        return;
      }
      if (raw === 'no-speech') {
        if (!run.audioReady) { fail(s, 'service-not-ready', true); return; }
        // Browser no-speech is a run end (one retry allowed, see onend) unless the logical timeout has elapsed.
        run.noSpeech = true;
        return;
      }
      if (raw === 'aborted' && s.status === 'stopping') return;
      const code: RecognitionErrorCode = KNOWN_BROWSER_CODES.has(raw)
        ? raw as RecognitionErrorCode
        : 'unknown';
      fail(s, code, !FATAL_CODES.has(code));
    };

    rec.onend = (): void => {
      if (!live()) return;
      diagnostic('onend', { run: run.id });
      clearTimers(s, ['connection', 'noSpeech']);
      detachRun(run);
      s.run = null;
      s.speechActive = false;
      s.soundDetected = null;
      if (s.status === 'stopping') {
        finish(s, 'completed', s.endReason, null);
        return;
      }
      if (!run.audioReady && !run.hadResult) {
        fail(s, 'service-not-ready', true);
        return;
      }
      if (run.noSpeech) {
        // TRD §5: one retry after browser no-speech, then manual; the second ends the session.
        s.browserNoSpeechEnds += 1;
        if (s.browserNoSpeechEnds >= 2) {
          fail(s, 'no-speech', true, 'no-speech');
          return;
        }
      }
      const immediate = !run.hadResult && now() - run.startedAt < limits.immediateFailureMs;
      s.immediateFailures = immediate ? s.immediateFailures + 1 : 0;
      if (
        s.immediateFailures >= limits.maxConsecutiveImmediateFailures
        || s.restarts >= limits.maxRestarts
      ) {
        fail(s, 'restart-limit', true);
        return;
      }
      // Exactly one follow-up per browser end, on a macrotask; timers keep running.
      armSilence(s);
      if (active !== s) return;
      s.restarts += 1;
      if (s.interimText) s.previousInterim.push(s.interimText);
      s.interimText = '';
      s.timers.restart = setTimeout(() => {
        delete s.timers.restart;
        restart(s);
      }, 0);
      emit(s);
    };
  }

  function startRun(s: Session): void {
    let recognition: BrowserRecognitionLike;
    s.runCount += 1;
    try {
      if (!s.ctor) throw new Error('no recognition constructor');
      recognition = new s.ctor();
      recognition.lang = 'hi-IN';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 3;
    } catch (error) {
      diagnostic('start-threw', { run: s.runCount, exceptionName: error instanceof Error ? error.name : 'Error' });
      fail(s, 'start-failed', true);
      return;
    }
    let localApplied = false;
    if (!s.localDisabled && s.ctor && localAvailability.get(s.ctor) === 'available' && 'processLocally' in recognition) {
      try {
        (recognition as { processLocally?: boolean }).processLocally = true;
        localApplied = true;
      } catch {
        localApplied = false;
      }
    }
    const run: RunState = {
      id: s.runCount,
      recognition,
      startedAt: now(),
      hadResult: false,
      noSpeech: false,
      ended: false,
      pendingInterim: new Map(),
      audioReady: false,
      hintsApplied: !s.hintsDisabled && applyMedicalPhrases(recognition, s.context, s.hints),
      localApplied,
    };
    s.run = run;
    s.status = 'connecting';
    bindHandlers(s, run);
    s.timers.connection = setTimeout(() => {
      delete s.timers.connection;
      if (!isCurrentRun(s, run) || run.audioReady || s.status === 'stopping') return;
      diagnostic('connection-timeout', { run: run.id });
      fail(s, 'connection-timeout', true);
    }, limits.connectionMs);
    emit(s);
    if (active !== s || s.run !== run || active.status === 'stopping') return;
    try {
      diagnostic('start-called', { run: run.id });
      recognition.start();
      diagnostic('start-returned', { run: run.id });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      diagnostic('start-threw', { run: run.id, exceptionName: name });
      const code = name === 'NotAllowedError' ? 'not-allowed'
        : name === 'SecurityError' ? 'service-not-allowed'
          : name === 'NotFoundError' || name === 'NotReadableError' ? 'audio-capture'
            : name === 'NetworkError' ? 'network' : 'start-failed';
      fail(s, code, !FATAL_CODES.has(code));
    }
  }

  function restart(s: Session): void {
    if (active !== s || s.status === 'stopping') return;
    if (!online(s)) {
      fail(s, 'offline', true);
      return;
    }
    startRun(s);
  }

  function tick(s: Session): void {
    if (active !== s) return;
    if (!online(s)) {
      fail(s, 'offline', true);
      return;
    }
    emit(s);
  }

  function start(
    options: { recordingId: string; isOnline: () => boolean; context?: string; hints?: readonly string[] },
    onUpdate: (snapshot: RecordingSnapshot) => void,
  ): boolean {
    if (active) return false;
    const ctor = deps.Recognition ?? defaultRecognition();
    const startedAt = now();
    const s: Session = {
      recordingId: options.recordingId,
      isOnline: options.isOnline,
      onUpdate,
      ctor: ctor ?? null,
      context: options.context,
      hints: options.hints?.length ? Object.freeze([...options.hints]) : undefined,
      startedAt,
      status: 'connecting',
      segments: [],
      alternatives: [],
      hintsDisabled: false,
      localDisabled: false,
      seen: new Set(),
      interimText: '',
      previousInterim: [],
      soundDetected: null,
      endReason: null,
      error: null,
      runCount: 0,
      run: null,
      restarts: 0,
      immediateFailures: 0,
      browserNoSpeechEnds: 0,
      lastSpeechAt: null,
      speechActive: false,
      timers: {},
      tick: null,
    };
    active = s;
    if (!ctor) {
      fail(s, 'unsupported', false);
      return false;
    }
    if (!online(s)) {
      fail(s, 'offline', true);
      return false;
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      fail(s, 'insecure-context', false);
      return false;
    }
    s.timers.max = setTimeout(() => {
      diagnostic('max-duration', { run: s.runCount });
      requestStop(s, 'max-duration');
    }, limits.maxSessionMs);
    s.tick = setInterval(() => tick(s), 1000);
    emit(s);
    if (active !== s) return false;
    probeLocalAvailability(ctor);
    startRun(s);
    return active === s;
  }

  return {
    start,
    stop(): void {
      const s = active;
      if (s) requestStop(s, 'stopped');
    },
    cancel(): void {
      const s = active;
      if (!s) return;
      diagnostic('cancel-called', { run: s.runCount });
      active = null;
      teardown(s);
      s.status = 'cancelled';
      s.endReason = 'cancelled';
      s.error = null;
      s.soundDetected = null;
      s.speechActive = false;
      s.interimText = '';
      diagnostic('cancelled', { run: s.runCount, status: 'cancelled' });
      emit(s);
    },
    isActive(): boolean {
      return active !== null;
    },
  };
}
