import type { ConfirmationPrompt } from '../../domain/confirmation';
import type { TargetedParseOrigin } from '../../domain/engineContracts';
import type { VocabularySnapshot } from '../../domain/types';
import type { LiveRecognizer, RecordingSnapshot, SpeechSynthesisProvider } from '../../services/speech/contracts';
import type { SpeechCapabilities } from '../../services/speech/capabilities';
import type { VisitController, VisitSessionContext } from '../visit-workflow/contracts';

/** What a recording is FOR, captured when the mic is pressed (lead-owned contract). */
export type ListeningContext =
  | Readonly<{ kind: 'visit_summary' }>
  /** The exact active prompt at start; a later prompt never receives this answer. */
  | Readonly<{ kind: 'confirmation'; prompt: ConfirmationPrompt }>
  /** Missing-field answer or correction; the active targeted origin (field + version) at start. */
  | Readonly<{ kind: 'field_answer'; origin: TargetedParseOrigin }>;

export type VoiceAvailability =
  | 'available' | 'unsupported' | 'offline' | 'no-consent' | 'permission-denied' | 'microphone-unavailable';

export type VoiceCaptureState = Readonly<{
  availability: VoiceAvailability;
  /** Live view of the current or last logical recording; null before the first. */
  recording: RecordingSnapshot | null;
  listening: ListeningContext | null;
  /** Visit identity captured at start; results are dropped if it no longer matches the controller. */
  visit: VisitSessionContext | null;
  /** Failed LOGICAL recording attempts for the current target (restarts never count). */
  failures: number;
  /** Text recognized but not finalized (or cut by an error/offline); offered for explicit typed submission only. */
  recoveredText: string | null;
  /** Original prompt for interrupted text, separate from active capture ownership. */
  recoveredContext?: ListeningContext | null;
}>;

export type AssistantCaptureOptions = {
  consentGranted: boolean;
  onFinal: (text: string) => void;
  onUpdate?: (snapshot: RecordingSnapshot) => void;
  hints?: readonly string[];
};

export interface VoiceCapture {
  getState(): VoiceCaptureState;
  subscribe(listener: () => void): () => void;
  /** Refuses (false, no mic) without consent, offline, unsupported, after permission denial, or while busy. Cancels TTS first. */
  start(context: ListeningContext): boolean;
  stop(): void;
  cancel(): void;
  /** Single-owner assistant session using the same recognizer and mutual exclusion with clinical/TTS. */
  startAssistant?(options: AssistantCaptureOptions): boolean;
  stopAssistant?(): void;
  cancelAssistant?(): void;
  isBusy?(): boolean;
  /** Speak a prompt; stops any recording first so the app can never hear itself as an answer. */
  speak: SpeechSynthesisProvider['speak'];
  /** Optional synchronous user-gesture unlock for mobile TTS (iOS Safari & iOS Chrome). */
  unlockSpeech?(): void;
  clearRecovered(): void;
}

export type VoiceCaptureDependencies = {
  recognizer: LiveRecognizer;
  synthesis: SpeechSynthesisProvider;
  controller: VisitController;
  /** Actual network AND not simulated offline. */
  isOnline: () => boolean;
  capabilities: () => SpeechCapabilities;
  /** Optional test/platform adapter. The returned stream is stopped before recognition starts. */
  requestMicrophone?: () => Promise<{ getTracks(): Array<{ stop(): void }> }>;
  createId?: () => string;
  getVocabulary?: () => VocabularySnapshot;
};
