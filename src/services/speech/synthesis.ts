import type { SpeechSynthesisProvider, SynthesisVoice } from './contracts';

export type SynthesisFailureCode =
  | 'SYNTHESIS_UNAVAILABLE' | 'HINDI_VOICE_UNAVAILABLE' | 'INVALID_PROMPT'
  | 'PLAYBACK_FAILED' | 'PLAYBACK_TIMEOUT' | 'CANCELLED';

export class SpeechSynthesisFailure extends Error {
  constructor(readonly code: SynthesisFailureCode) {
    super(code);
    this.name = 'SpeechSynthesisFailure';
  }
}

export type BrowserSynthesisEnvironment = {
  speechSynthesis?: Pick<SpeechSynthesis,
    'getVoices' | 'speak' | 'cancel' | 'addEventListener' | 'removeEventListener'>;
  SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
};

export type BrowserSynthesisOptions = {
  environment?: BrowserSynthesisEnvironment;
  voiceWaitMs?: number;
  completionTimeoutMs?: number;
};

function browserEnvironment(): BrowserSynthesisEnvironment | undefined {
  return typeof window === 'undefined' ? undefined : window;
}

function voiceId(voice: SpeechSynthesisVoice): string {
  return `${voice.voiceURI || voice.name}:${voice.lang}`;
}

function hindiVoice(voice: SpeechSynthesisVoice): boolean {
  return /^hi(?:[-_]|$)/i.test(voice.lang);
}

/** Browser output only. Cancellation is the Phase 4 microphone-exclusion boundary. */
export function createBrowserSpeechSynthesis({
  environment = browserEnvironment(), voiceWaitMs = 1000, completionTimeoutMs = 15_000,
}: BrowserSynthesisOptions = {}): SpeechSynthesisProvider {
  if (!Number.isFinite(voiceWaitMs) || voiceWaitMs < 0
    || !Number.isFinite(completionTimeoutMs) || completionTimeoutMs <= 0) {
    throw new RangeError('Speech synthesis waits must be finite and bounded.');
  }
  const synthesis = environment?.speechSynthesis;
  const Utterance = environment?.SpeechSynthesisUtterance;
  let generation = 0;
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
  const stopBrowser = () => {
    try { synthesis?.cancel(); }
    catch { /* Written confirmation remains available even if the browser fails. */ }
  };

  const cancel = () => {
    generation += 1;
    const previous = active;
    active = null;
    if (previous) {
      previous.cleanup();
      previous.reject(new SpeechSynthesisFailure('CANCELLED'));
    }
    stopBrowser();
  };

  return {
    getVoices(): readonly SynthesisVoice[] {
      return voices().map((voice) => ({ id: voiceId(voice), name: voice.name, language: voice.lang }));
    },
    cancel,
    speak(options): Promise<void> {
      cancel();
      if (!options.sessionId.trim() || !options.text.trim() || !/^hi(?:[-_]|$)/i.test(options.language)) {
        return Promise.reject(new SpeechSynthesisFailure('INVALID_PROMPT'));
      }
      if (!synthesis || typeof synthesis.speak !== 'function' || !Utterance) {
        return Promise.reject(new SpeechSynthesisFailure('SYNTHESIS_UNAVAILABLE'));
      }
      return new Promise<void>((resolve, reject) => {
        const requestGeneration = ++generation;
        // eslint-disable-next-line prefer-const -- assigned below, after the cleanup closures that clear it
        let voiceTimer: ReturnType<typeof setTimeout> | undefined;
        let completionTimer: ReturnType<typeof setTimeout> | undefined;
        let listeningForVoices = false;
        let utterance: SpeechSynthesisUtterance | null = null;
        const current = () => active?.generation === requestGeneration
          && active.sessionId === options.sessionId;
        const cleanup = () => {
          clearTimeout(voiceTimer);
          clearTimeout(completionTimer);
          if (listeningForVoices) synthesis.removeEventListener('voiceschanged', loadVoice);
          listeningForVoices = false;
          if (utterance) {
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
        const loadVoice = () => {
          if (!current() || utterance) return;
          const available = voices().filter(hindiVoice);
          const voice = options.voiceId
            ? available.find((item) => voiceId(item) === options.voiceId)
            : available.find((item) => /^hi[-_]IN$/i.test(item.lang)) ?? available[0];
          if (!voice) return;
          clearTimeout(voiceTimer);
          if (listeningForVoices) synthesis.removeEventListener('voiceschanged', loadVoice);
          listeningForVoices = false;
          try {
            utterance = new Utterance(options.text);
            utterance.lang = options.language.replace('_', '-');
            utterance.voice = voice;
            utterance.onend = () => finish();
            utterance.onerror = () => finish('PLAYBACK_FAILED');
            active!.utterance = utterance;
            completionTimer = setTimeout(() => finish('PLAYBACK_TIMEOUT'), completionTimeoutMs);
            synthesis.speak(utterance);
          } catch { finish('PLAYBACK_FAILED'); }
        };
        active = { generation: requestGeneration, sessionId: options.sessionId, utterance, cleanup, reject };
        listeningForVoices = true;
        synthesis.addEventListener('voiceschanged', loadVoice);
        voiceTimer = setTimeout(() => finish('HINDI_VOICE_UNAVAILABLE'), voiceWaitMs);
        loadVoice();
      });
    },
  };
}
