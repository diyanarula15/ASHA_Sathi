import { useId, useSyncExternalStore, type ReactNode } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { Icon } from '../../components/Icon';
import { failureMessage, voiceCopy } from '../../i18n/voice';
import type { RecordingSnapshot } from '../../services/speech/contracts';
import type { ListeningContext, VoiceCapture, VoiceCaptureState } from './contracts';
import '../../styles/voice.css';

type Props = {
  voice: VoiceCapture;
  context: ListeningContext;
  label: string;
  /** Receives recovered (not finalized) text; the screen copies it into its own typed input. */
  onRecovered?: (text: string) => void;
  /** Screen-level block, e.g. while the visit is being processed. */
  disabled?: boolean;
  recoveryOnly?: boolean;
};

/** True only when the active recording belongs to exactly this prompt, field answer or visit. */
function isSameContext(active: ListeningContext | null, context: ListeningContext): boolean {
  if (!active) return false;
  switch (context.kind) {
    case 'visit_summary':
      return active.kind === 'visit_summary';
    case 'confirmation':
      return active.kind === 'confirmation'
        && active.prompt.sessionId === context.prompt.sessionId
        && active.prompt.promptId === context.prompt.promptId;
    case 'field_answer':
      return active.kind === 'field_answer'
        && active.origin.sessionId === context.origin.sessionId
        && active.origin.requestId === context.origin.requestId
        && active.origin.field === context.origin.field;
  }
}

function formatElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function statusText(recording: RecordingSnapshot | null): string {
  switch (recording?.status) {
    case 'connecting': return voiceCopy.connecting;
    case 'listening': return voiceCopy.recording;
    case 'stopping': return voiceCopy.processing;
    default: return '';
  }
}

export function MicControl({ voice, context, label, onRecovered, disabled = false, recoveryOnly = false }: Props) {
  const state: VoiceCaptureState = useSyncExternalStore(voice.subscribe, voice.getState, voice.getState);
  const reasonId = useId();
  const ours = isSameContext(state.listening, context);
  const recording = ours ? state.recording : null;
  const status = recording?.status ?? 'idle';
  const active = status === 'connecting' || status === 'listening' || status === 'stopping';
  const reason = state.availability === 'available' ? null : voiceCopy.unavailable[state.availability];
  const unavailable = reason !== null;
  const failed = ours && status === 'error';

  let action: ReactNode;
  if (active && recording) {
    if (status === 'connecting') {
      action = (
        <button type="button" className="mic-control-button mic-control-button--stop" onClick={voice.cancel}>
          <span className="mic-control-square" aria-hidden="true" />
          <span>{voiceCopy.cancel}</span>
        </button>
      );
    } else {
      action = (
        <button
          type="button"
          className="mic-control-button mic-control-button--stop"
          disabled={status !== 'listening' || disabled}
          onClick={() => voice.stop()}
        >
          <span className="mic-control-square" aria-hidden="true" />
          <span>{voiceCopy.stop}</span>
        </button>
      );
    }
  } else {
    action = (
      <button
        type="button"
        className="mic-control-button"
        aria-label={label}
        aria-describedby={unavailable ? reasonId : undefined}
        disabled={unavailable || disabled}
        onClick={() => { voice.start(context); }}
      >
        <Icon name="mic" size={40} />
      </button>
    );
  }

  const recovered = ours ? state.recoveredText : null;
  const recovery = recovered && (
    <div className="mic-control-recovered">
      <p className="mic-control-recovered-title">{voiceCopy.recovered}</p>
      <p className="mic-control-recovered-text">{recovered}</p>
      {onRecovered && (
        <PrimaryButton variant="secondary" disabled={active || disabled} onClick={() => {
          onRecovered(recovered);
          voice.clearRecovered();
        }}>
          {voiceCopy.recoveredUse}
        </PrimaryButton>
      )}
    </div>
  );
  if (recoveryOnly) return recovery || null;

  return (
    <div className="mic-control" data-state={status}>
      <div className="mic-control-stage">
        {status === 'listening' && <span className="mic-control-ring" aria-hidden="true" />}
        {action}
      </div>

      {status === 'listening' && recording && (
        <>
          <p className="mic-control-elapsed">{formatElapsed(recording.elapsedMs)}</p>
          {recording.soundDetected !== null && (
            <StatusLabel tone={recording.soundDetected ? 'teal' : 'neutral'}>
              {recording.soundDetected ? voiceCopy.soundOn : voiceCopy.soundOff}
            </StatusLabel>
          )}
        </>
      )}

      {(status === 'listening' || status === 'stopping') && recording && (
        <p className="mic-control-transcript" data-testid="mic-transcript">
          {recording.finalText || recording.interimText ? (
            <>
              {recording.finalText && <span className="mic-control-final">{recording.finalText}</span>}
              {recording.interimText && <span className="mic-control-interim"> {recording.interimText}</span>}
            </>
          ) : (
            <span className="mic-control-placeholder">{voiceCopy.listening}</span>
          )}
        </p>
      )}

      {/* The only live region: final status messages, never interim words. */}
      <p className="mic-control-status" role="status" aria-live="polite">
        {failed ? failureMessage(recording?.error?.code) : statusText(recording)}
      </p>

      {reason !== null && !active && (
        <p id={reasonId} className="mic-control-reason">{reason}</p>
      )}

      {recovery}

      {ours && state.failures >= 2 && (
        <p className="mic-control-emphasis">{voiceCopy.manualEmphasis}</p>
      )}
    </div>
  );
}
