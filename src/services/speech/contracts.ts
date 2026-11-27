export type { SpeechEvent, SpeechProvider } from '../../domain/types'

/** Input origin stays explicit; a sample is never a successful live recording. */
export interface TranscriptInput {
  sessionId: string
  source: 'sample' | 'typed'
  text: string
}

export interface SampleInputProvider {
  start(
    options: { sessionId: string; sampleId: string },
    emit: (input: TranscriptInput) => void,
  ): Promise<void>
  cancel(): void
}

export interface SynthesisVoice {
  id: string
  language: string
  name: string
}

/** Phase 3 implements playback; Phase 4 must exclude simultaneous capture. */
export interface SpeechSynthesisProvider {
  getVoices(): readonly SynthesisVoice[]
  speak(options: {
    sessionId: string
    language: string
    text: string
    voiceId?: string
  }): Promise<void>
  cancel(): void
}
