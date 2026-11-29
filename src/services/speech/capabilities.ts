export interface SpeechEnvironment {
  SpeechRecognition?: unknown
  webkitSpeechRecognition?: unknown
  speechSynthesis?: {
    getVoices(): readonly { lang: string }[]
    addEventListener?(type: 'voiceschanged', listener: () => void): void
    removeEventListener?(type: 'voiceschanged', listener: () => void): void
  }
}

export interface SpeechCapabilities {
  recognition: 'local' | 'standard' | 'webkit' | 'unsupported'
  recognitionSupported: boolean
  synthesisSupported: boolean
  hindiVoiceAvailable: boolean
}

function browserEnvironment(): SpeechEnvironment | undefined {
  return typeof window === 'undefined' ? undefined : window
}

/** API presence is not proof that permission, Hindi or the vendor service works. */
export function detectSpeechCapabilities(
  scope: SpeechEnvironment | undefined = browserEnvironment(),
): SpeechCapabilities {
  const recognition = scope === browserEnvironment() && localCaptureSupported() && getLocalSpeechStatus().state === 'ready' ? 'local'
    : typeof scope?.SpeechRecognition === 'function'
    ? 'standard'
    : typeof scope?.webkitSpeechRecognition === 'function'
      ? 'webkit'
      : 'unsupported'
  const synthesis = scope?.speechSynthesis
  let hindiVoiceAvailable = false

  // A browser may populate this list later or fail while loading its voice list.
  try {
    hindiVoiceAvailable = synthesis?.getVoices().some(
      ({ lang }) => /^hi(?:[-_]|$)/i.test(lang),
    ) ?? false
  } catch {
    hindiVoiceAvailable = false
  }

  return {
    recognition,
    recognitionSupported: recognition !== 'unsupported',
    synthesisSupported: typeof synthesis?.getVoices === 'function',
    hindiVoiceAvailable,
  }
}

/** Observe asynchronously loaded synthesis voices without starting audio. */
export function subscribeSpeechCapabilities(
  listener: (capabilities: SpeechCapabilities) => void,
  scope: SpeechEnvironment | undefined = browserEnvironment(),
): () => void {
  const update = () => listener(detectSpeechCapabilities(scope))
  update()
  scope?.speechSynthesis?.addEventListener?.('voiceschanged', update)
  const unsubscribeLocal = scope === browserEnvironment() && localCaptureSupported() ? subscribeLocalSpeech(update) : () => undefined;
  return () => { scope?.speechSynthesis?.removeEventListener?.('voiceschanged', update); unsubscribeLocal(); }
}
import { getLocalSpeechStatus, localCaptureSupported, subscribeLocalSpeech } from './localStatus';

