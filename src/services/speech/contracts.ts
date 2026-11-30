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
  /** Optional synchronous user-gesture unlock for mobile browsers (iOS Safari & iOS Chrome). */
  unlock?(): void
}

/* ---------- Phase 4: live browser recognition (lead-owned contract) ---------- */

/** Central bounds for one LOGICAL recording session (not per browser run). TRD §5. */
export const RECOGNITION_LIMITS = Object.freeze({
  maxSessionMs: 60_000,
  /** Silence heuristic: time since the last result or speech event, not audio-level VAD. */
  silenceMs: 3_000,
  /** Await real audio capture readiness separately from silence/no-speech. */
  connectionMs: 15_000,
  noSpeechMs: 8_000,
  maxRestarts: 10,
  /** A browser run that ends within this time of starting, with no result, is an immediate failure. */
  immediateFailureMs: 1_000,
  maxConsecutiveImmediateFailures: 2,
  /** After a graceful stop, final results are accepted for this long. */
  stopGraceMs: 1_500,
})

export type RecordingStatus =
  | 'idle' | 'connecting' | 'listening' | 'stopping' | 'completed' | 'error' | 'cancelled'

export type RecognitionErrorCode =
  | 'not-allowed' | 'audio-capture' | 'no-speech' | 'network' | 'language-not-supported'
  | 'service-not-allowed' | 'aborted' | 'unsupported' | 'offline' | 'restart-limit'
  | 'start-failed' | 'connection-timeout' | 'service-not-ready' | 'insecure-context'
  | 'audio-too-large' | 'invalid-audio' | 'unknown'

export type RecordingEndReason =
  | 'stopped' | 'silence' | 'max-duration' | 'no-speech' | 'error' | 'cancelled'

/** One immutable view of the logical session, emitted on every change. */
export type RecordingSnapshot = Readonly<{
  recordingId: string
  status: RecordingStatus
  /** Final segments of every browser run, in order, each appended once. */
  finalText: string
  /** Current provisional text of the active run only. Never parsed automatically. */
  interimText: string
  /** null = the browser has not reported any sound/speech event in this session. */
  soundDetected: boolean | null
  /** Optional normalized live microphone energy (0..1) from local audio monitor; never persisted. */
  audioLevel?: number
  elapsedMs: number
  runCount: number
  endReason: RecordingEndReason | null
  error: Readonly<{ code: RecognitionErrorCode; recoverable: boolean }> | null
  /** Provider-ranked alternatives, in memory only; never chosen by clinical plausibility. */
  alternatives?: readonly Readonly<{ run: number; resultIndex: number; texts: readonly string[] }>[]
  /** Actual engine used for this recording, not the prospective default. */
  provider?: 'local' | 'browser'
}>

/**
 * Framework-free adapter over window.SpeechRecognition / webkitSpeechRecognition
 * (lang hi-IN, interimResults true, continuous false, maxAlternatives 3) with
 * controlled restarts. After cancel() no further onUpdate call is ever made.
 */
export interface LiveRecognizer {
  /** Ownership of the already-authorized stream transfers even when startup fails. */
  startWithStream?(
    options: { recordingId: string; isOnline: () => boolean; context?: string; hints?: readonly string[] },
    onUpdate: (snapshot: RecordingSnapshot) => void,
    stream: { getTracks(): Array<{ stop(): void }> },
  ): boolean
  /** Never throws; failures arrive as an 'error' snapshot. Starting while active is a no-op returning false. */
  start(
    options: { recordingId: string; isOnline: () => boolean; context?: string; hints?: readonly string[] },
    onUpdate: (snapshot: RecordingSnapshot) => void,
  ): boolean
  /** Graceful: accept final results for RECOGNITION_LIMITS.stopGraceMs, then 'completed'. */
  stop(): void
  /** Immediate: abort, clear timers, ignore every later browser callback. */
  cancel(): void
  isActive(): boolean
}
