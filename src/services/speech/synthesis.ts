import {
  isIOSWebKit,
  setBrowserAudioSessionType,
  unlockPlaybackAudioSession,
} from './audioSession';
import type { SpeechSynthesisProvider, SynthesisVoice } from './contracts';
import { suspendEarconAudio } from './earcons';

export type SynthesisFailureCode =
  | 'SYNTHESIS_UNAVAILABLE' | 'HINDI_VOICE_UNAVAILABLE' | 'INVALID_PROMPT'
  | 'PLAYBACK_FAILED' | 'PLAYBACK_TIMEOUT' | 'CANCELLED';

export class SpeechSynthesisFailure extends Error {
  constructor(readonly code: SynthesisFailureCode) {
    super(code);
    this.name = 'SpeechSynthesisFailure';
  }
}

export type BrowserSynthesisLike = Pick<
  SpeechSynthesis,
  'getVoices' | 'speak' | 'cancel' | 'addEventListener' | 'removeEventListener'
> & Partial<Pick<SpeechSynthesis, 'resume' | 'speaking' | 'pending' | 'paused'>>;

export type BrowserSynthesisEnvironment = {
  speechSynthesis?: BrowserSynthesisLike;
  SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
};

export type BrowserSynthesisOptions = {
  environment?: BrowserSynthesisEnvironment;
  voiceWaitMs?: number;
  completionTimeoutMs?: number;
  /** Enable mobile user-gesture priming (auto-enabled in real browsers, off in jsdom/mock tests unless set). */
  autoUnlock?: boolean;
  /** Optional start-watchdog timeout (ms) to catch silent browser autoplay drops; defaults to 2500ms in real browsers. */
  startWatchdogMs?: number;
};

function browserEnvironment(): BrowserSynthesisEnvironment | undefined {
  return typeof window === 'undefined' ? undefined : window;
}

function isRealBrowserEnvironment(environment: BrowserSynthesisEnvironment | undefined): boolean {
  if (typeof window === 'undefined' || environment !== window) return false;
  if (typeof navigator === 'undefined') return false;
  return !/jsdom/i.test(navigator.userAgent || '');
}

function isSafariOrIOSBrowser(): boolean {
  if (isIOSWebKit()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/jsdom/i.test(ua)) return false;
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|Android/i.test(ua);
}

function voiceId(voice: SpeechSynthesisVoice): string {
  return `${voice.voiceURI || voice.name}:${voice.lang}`;
}

function hindiVoice(voice: SpeechSynthesisVoice): boolean {
  return /^hi(?:[-_]|$)/i.test(voice.lang);
}

// Keep a strong reference to the active utterance until replaced so WebKit GC cannot drop onend callbacks.
const retained: { utterance: SpeechSynthesisUtterance | null } = { utterance: null };

/** Browser output only. Cancellation is the Phase 4 microphone-exclusion boundary. */
export function createBrowserSpeechSynthesis({
  environment = browserEnvironment(),
  voiceWaitMs = 1000,
  completionTimeoutMs = 15_000,
  autoUnlock,
  startWatchdogMs = 2_500,
}: BrowserSynthesisOptions = {}): SpeechSynthesisProvider {
  if (!Number.isFinite(voiceWaitMs) || voiceWaitMs < 0
    || !Number.isFinite(completionTimeoutMs) || completionTimeoutMs <= 0) {
    throw new RangeError('Speech synthesis waits must be finite and bounded.');
  }
  const synthesis = environment?.speechSynthesis;
  const Utterance = environment?.SpeechSynthesisUtterance;
  const realBrowser = isRealBrowserEnvironment(environment);
  const enableUnlock = autoUnlock ?? realBrowser;
  let generation = 0;
  let gestureUnlocked = false;
  let active: {
    generation: number;
    sessionId: string;
    utterance: SpeechSynthesisUtterance | null;
    cleanup: () => void;
    reject: (error: SpeechSynthesisFailure) => void;
  } | null = null;

  const voices = (): SpeechSynthesisVoice[] => {
    try { return synthesis ? Array.from(synthesis.getVoices()) : []; }
    catch { return []; }
  };

  const isBrowserBusy = (): boolean => Boolean(synthesis && (synthesis.speaking || synthesis.pending));

  const stopBrowser = (force = false) => {
    if (!synthesis) return;
    // On iOS Safari / WebKit, calling cancel() when nothing is speaking can poison the next speak().
    if (!force && typeof synthesis.speaking === 'boolean' && !synthesis.speaking && !synthesis.pending) {
      return;
    }
    try { synthesis.cancel(); }
    catch { /* Written confirmation remains available even if the browser fails. */ }
  };

  const resumeBrowserIfPaused = () => {
    if (!synthesis || typeof synthesis.resume !== 'function') return;
    if (synthesis.paused) {
      try { synthesis.resume(); }
      catch { /* Ignore resume failures in restricted contexts. */ }
    }
  };

  const primeSpeechEngine = (reprimeOnIOS = false) => {
    if (!enableUnlock || !synthesis || typeof synthesis.speak !== 'function' || !Utterance) return;
    // Warm up lazy iOS voice loading early.
    voices();
    unlockPlaybackAudioSession();
    if (active !== null || isBrowserBusy()) return;
    if (gestureUnlocked && !(reprimeOnIOS && isIOSWebKit())) return;
    gestureUnlocked = true;
    try {
      resumeBrowserIfPaused();
      const primer = new Utterance(' ');
      primer.lang = 'hi-IN';
      primer.volume = 0;
      primer.rate = 10;
      retained.utterance = primer;
      synthesis.speak(primer);
    } catch {
      // Never throw during passive gesture unlock.
    }
  };

  // Bubble-phase listener unlocks speechSynthesis on the user's first tap anywhere in the app
  // without colliding with taps that synchronously start a real utterance (where active !== null).
  if (realBrowser && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const onUserGesture = () => {
      if (!gestureUnlocked && active === null && !isBrowserBusy()) {
        primeSpeechEngine(false);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        gestureUnlocked = false;
      }
    };
    window.addEventListener('touchend', onUserGesture, { passive: true });
    window.addEventListener('click', onUserGesture, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const cancel = () => {
    generation += 1;
    const previous = active;
    active = null;
    if (previous) {
      previous.cleanup();
      previous.reject(new SpeechSynthesisFailure('CANCELLED'));
    }
    // Preserve explicit cancel() calls on minimal test stubs; avoid redundant cancel() when idle on real browsers.
    const shouldForce = previous !== null || typeof synthesis?.speaking !== 'boolean';
    stopBrowser(shouldForce);
  };

  return {
    getVoices(): readonly SynthesisVoice[] {
      return voices().map((voice) => ({ id: voiceId(voice), name: voice.name, language: voice.lang }));
    },
    unlock(): void {
      primeSpeechEngine(true);
    },
    cancel,
    speak(options): Promise<void> {
      const hadActive = active !== null;
      const browserWasBusy = isBrowserBusy();
      generation += 1;
      const previous = active;
      active = null;
      if (previous) {
        previous.cleanup();
        previous.reject(new SpeechSynthesisFailure('CANCELLED'));
      }
      // Only cancel browser queue if something was actually speaking/pending; avoids WebKit cancel-swallows-speak bug.
      if (hadActive || browserWasBusy) {
        stopBrowser(true);
      }

      if (!options.sessionId.trim() || !options.text.trim() || !/^hi(?:[-_]|$)/i.test(options.language)) {
        return Promise.reject(new SpeechSynthesisFailure('INVALID_PROMPT'));
      }
      if (!synthesis || typeof synthesis.speak !== 'function' || !Utterance) {
        return Promise.reject(new SpeechSynthesisFailure('SYNTHESIS_UNAVAILABLE'));
      }

      const normalizedLang = options.language.replace('_', '-');
      const effectiveCompletionMs = completionTimeoutMs >= 10_000
        ? Math.max(completionTimeoutMs, Math.min(45_000, options.text.length * 140))
        : completionTimeoutMs;

      return new Promise<void>((resolve, reject) => {
        const requestGeneration = ++generation;
        let voiceTimer: ReturnType<typeof setTimeout> | undefined;
        let completionTimer: ReturnType<typeof setTimeout> | undefined;
        let deferSpeakTimer: ReturnType<typeof setTimeout> | undefined;
        let resumeNudgeTimer: ReturnType<typeof setTimeout> | undefined;
        let startWatchdogTimer: ReturnType<typeof setTimeout> | undefined;
        let listeningForVoices = false;
        let utterance: SpeechSynthesisUtterance | null = null;
        let started = false;

        const current = () => active?.generation === requestGeneration
          && active.sessionId === options.sessionId;

        const cleanup = () => {
          clearTimeout(voiceTimer);
          clearTimeout(completionTimer);
          clearTimeout(deferSpeakTimer);
          clearTimeout(resumeNudgeTimer);
          clearTimeout(startWatchdogTimer);
          if (listeningForVoices) synthesis.removeEventListener('voiceschanged', loadVoice);
          listeningForVoices = false;
          if (utterance) {
            utterance.onstart = null;
            utterance.onend = null;
            utterance.onerror = null;
          }
        };

        const finish = (code?: SynthesisFailureCode) => {
          if (!current()) return;
          active = null;
          cleanup();
          if (code) { stopBrowser(); reject(new SpeechSynthesisFailure(code)); }
          else resolve();
        };

        const dispatchUtterance = (selectedVoice: SpeechSynthesisVoice | null) => {
          if (!current() || utterance) return;
          clearTimeout(voiceTimer);
          if (listeningForVoices) synthesis.removeEventListener('voiceschanged', loadVoice);
          listeningForVoices = false;

          const startSpeaking = () => {
            if (!current() || utterance) return;
            try {
              if (realBrowser) {
                suspendEarconAudio();
                setBrowserAudioSessionType('playback');
              }
              resumeBrowserIfPaused();
              utterance = new Utterance(options.text);
              utterance.lang = selectedVoice?.lang ? selectedVoice.lang.replace('_', '-') : normalizedLang;
              utterance.volume = 1;
              utterance.rate = 1;
              utterance.pitch = 1;
              if (selectedVoice) {
                utterance.voice = selectedVoice;
              }
              utterance.onstart = () => {
                started = true;
                clearTimeout(startWatchdogTimer);
              };
              utterance.onend = () => finish();
              utterance.onerror = () => finish('PLAYBACK_FAILED');
              active!.utterance = utterance;
              retained.utterance = utterance;
              completionTimer = setTimeout(() => finish('PLAYBACK_TIMEOUT'), effectiveCompletionMs);
              synthesis.speak(utterance);

              // Unstick iOS Safari / Chrome queues that occasionally enter paused state right after speak().
              if (typeof synthesis.resume === 'function') {
                resumeNudgeTimer = setTimeout(() => {
                  if (current() && synthesis.paused) {
                    try { synthesis.resume?.(); } catch { /* ignore */ }
                  }
                }, 120);
              }

              // In real browsers (which expose boolean speaking/pending), detect silent autoplay drops promptly
              // instead of leaving UI stuck in "speaking" state for 15+ seconds.
              if (
                startWatchdogMs > 0
                && typeof synthesis.speaking === 'boolean'
                && typeof synthesis.pending === 'boolean'
              ) {
                startWatchdogTimer = setTimeout(() => {
                  if (current() && !started && !synthesis.speaking && !synthesis.pending) {
                    finish('PLAYBACK_FAILED');
                  }
                }, startWatchdogMs);
              }
            } catch {
              finish('PLAYBACK_FAILED');
            }
          };

          // When interrupting already-active speech on Safari/iOS WebKit, allow cancel() one tick to settle
          // so WebKit does not swallow the newly queued utterance. When idle, speak synchronously to keep user gestures.
          if ((hadActive || browserWasBusy) && isSafariOrIOSBrowser()) {
            deferSpeakTimer = setTimeout(startSpeaking, 60);
          } else {
            startSpeaking();
          }
        };

        const loadVoice = () => {
          if (!current() || utterance) return;
          const available = voices().filter(hindiVoice);
          if (options.voiceId) {
            const matched = available.find((item) => voiceId(item) === options.voiceId);
            if (!matched) return;
            dispatchUtterance(matched);
            return;
          }
          const preferred = available.find((item) => /^hi[-_]IN$/i.test(item.lang)) ?? available[0] ?? null;
          // On iOS Safari & iOS Chrome, getVoices() may be empty or omit hi-IN due to privacy/lazy loading
          // even though AVSpeechSynthesizer natively speaks utterance.lang = 'hi-IN'. Speak synchronously.
          dispatchUtterance(preferred);
        };

        active = { generation: requestGeneration, sessionId: options.sessionId, utterance, cleanup, reject };
        if (options.voiceId) {
          listeningForVoices = true;
          synthesis.addEventListener('voiceschanged', loadVoice);
          voiceTimer = setTimeout(() => finish('HINDI_VOICE_UNAVAILABLE'), voiceWaitMs);
        }
        loadVoice();
      });
    },
  };
}
