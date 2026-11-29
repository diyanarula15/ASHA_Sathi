import { useEffect, useId, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Icon } from '../../components/Icon';
import { WireMicHalo, type MicHaloState } from '../../components/WireMicHalo';
import { useLang } from '../../i18n/locale';
import { failureMessage, voiceCopy } from '../../i18n/voice';
import type { RecordingSnapshot } from '../../services/speech/contracts';
import { playEarcon } from '../../services/speech/earcons';
import type { ListeningContext, VoiceCapture, VoiceCaptureState } from './contracts';
import { getLocalSpeechStatus, subscribeLocalSpeech } from '../../services/speech/localStatus';
import '../../styles/voice.css';

type Props = {
  voice: VoiceCapture;
  context: ListeningContext;
  label: string;
  /** Receives recovered (not finalized) text; the screen copies it into its own typed input. */
  onRecovered?: (text: string) => void;
  /** Screen-level block, e.g. while the visit is being processed. */
  disabled?: boolean;
  /** Reflects parent workflow processing state in the wireframe animation. */
  processing?: boolean;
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

const HOLD_MS = 450;   // shorter presses are taps: recording continues hands-free
const LOCK_PX = 64;    // slide this far up while holding to lock
const EQUALIZER_BARS = [0.35, 0.55, 0.42, 0.72, 0.5, 0.88, 0.62, 0.96, 1.0, 0.92, 0.78, 0.94, 0.66, 0.82, 0.48, 0.68, 0.44, 0.34] as const;

function statusText(recording: RecordingSnapshot | null, reconnecting: boolean, processing: boolean): string {
  if (processing) return voiceCopy.processing;
  switch (recording?.status) {
    case 'connecting': return reconnecting ? voiceCopy.recording : voiceCopy.connecting;
    case 'listening': return voiceCopy.recording;
    case 'stopping': return voiceCopy.processing;
    case 'completed': return voiceCopy.completedStatus;
    default: return '';
  }
}

function buildBrowserAlternatives(recording: RecordingSnapshot | null): string[] {
  if (!recording || recording.provider !== 'browser' || !recording.alternatives?.length) return [];
  const entries = recording.alternatives;
  const primary = entries.map((entry) => entry.texts[0]?.trim() ?? '');
  const baseline = recording.finalText.trim();
  const candidates: string[] = [];
  const seen = new Set<string>(baseline ? [baseline] : []);
  for (let altIdx = 1; altIdx <= 2; altIdx += 1) {
    for (let segIdx = 0; segIdx < entries.length; segIdx += 1) {
      const alt = entries[segIdx]?.texts[altIdx]?.trim();
      if (!alt || alt === primary[segIdx]) continue;
      const combined = primary.map((text, index) => (index === segIdx ? alt : text)).filter(Boolean).join(' ').trim();
      if (combined && !seen.has(combined)) {
        seen.add(combined);
        candidates.push(combined);
        if (candidates.length >= 2) return candidates;
      }
    }
  }
  return candidates;
}

export function MicControl({
  voice,
  context,
  label,
  onRecovered,
  disabled = false,
  processing = false,
  recoveryOnly = false,
}: Props) {
  useLang();
  const state: VoiceCaptureState = useSyncExternalStore(voice.subscribe, voice.getState, voice.getState);
  const localSpeech = useSyncExternalStore(subscribeLocalSpeech, getLocalSpeechStatus, getLocalSpeechStatus);
  const reasonId = useId();
  const ours = isSameContext(state.listening, context);
  const recording = ours ? state.recording : null;
  const status = recording?.status ?? 'idle';
  const reconnecting = status === 'connecting' && !!recording
    && (recording.runCount > 1 || !!recording.finalText || !!recording.interimText);
  const active = status === 'connecting' || status === 'listening' || status === 'stopping';
  const reason = state.availability === 'available' ? null : voiceCopy.unavailable[state.availability];
  const unavailable = reason !== null;
  const failed = ours && status === 'error';
  const completed = ours && status === 'completed' && !processing;

  const haloState: MicHaloState = failed
    ? 'error'
    : processing || status === 'stopping'
      ? 'processing'
      : status === 'listening' || reconnecting
        ? 'listening'
        : status === 'connecting'
          ? 'connecting'
          : completed
            ? 'completed'
            : 'idle';

  // Play subtle acoustic earcons on live recording status transitions (never on initial mount).
  const prevStatusRef = useRef<string>(status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!ours || prev === status) return;
    if (status === 'listening' && prev !== 'listening') {
      playEarcon('start');
    } else if (status === 'stopping' && prev === 'listening') {
      playEarcon('stop');
    } else if (status === 'completed' && (prev === 'listening' || prev === 'stopping')) {
      playEarcon('complete');
    } else if (status === 'error' && (prev === 'connecting' || prev === 'listening' || prev === 'stopping')) {
      playEarcon('error');
    }
  }, [ours, status]);

  // Press-and-hold: a tap records hands-free; holding records until release unless slid up onto the lock.
  const [hold, setHold] = useState<{ y: number; at: number; dy: number; locked: boolean } | null>(null);
  // True only between a press that started recording and the synthetic click that mobile browsers fire right after it.
  const pressStarted = useRef(false);
  const pressEndedAt = useRef(0);
  const canStart = !active && !unavailable && !disabled;
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    pressStarted.current = false;
    pressEndedAt.current = 0;
    if (!canStart || event.button !== 0 || !(event.target as Element).closest('.mic-control-button')) return;
    if (!voice.start(context)) return;
    pressStarted.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setHold({ y: event.clientY, at: Date.now(), dy: 0, locked: false });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!hold || hold.locked) return;
    const dy = Math.min(0, event.clientY - hold.y);
    if (dy <= -LOCK_PX) { navigator.vibrate?.(12); setHold({ ...hold, dy, locked: true }); } else setHold({ ...hold, dy });
  };
  const onPointerUp = () => {
    if (pressStarted.current) pressEndedAt.current = Date.now();
    if (!hold) return;
    // An unlocked hold ends on release even if permission/service startup is pending.
    if (!hold.locked && Date.now() - hold.at >= HOLD_MS && (status === 'listening' || status === 'connecting')) voice.stop();
    setHold(null);
  };
  const holding = hold !== null && !hold.locked && active;
  // The synthetic click that ends that press must not reach the stop/cancel button that replaced the mic under the finger.
  const fromPress = () => {
    const was = pressStarted.current;
    pressStarted.current = false;
    const endedAt = pressEndedAt.current;
    pressEndedAt.current = 0;
    return was && (endedAt === 0 || Date.now() - endedAt < 1000);
  };

  let action: ReactNode;
  if (holding) {
    action = <span className="mic-control-button mic-control-button--held" aria-hidden="true"><Icon name="mic" size={38} /></span>;
  } else if (active && recording) {
    if (status === 'connecting' && !reconnecting) {
      action = (
        <button type="button" className="mic-control-button mic-control-button--stop" onClick={() => { if (!fromPress()) voice.cancel(); }}>
          <span className="mic-control-square" aria-hidden="true" />
          <span>{voiceCopy.cancel}</span>
        </button>
      );
    } else {
      action = (
        <button
          type="button"
          className="mic-control-button mic-control-button--stop"
          disabled={disabled}
          onClick={() => { if (!fromPress()) { if (status === 'stopping') voice.cancel(); else voice.stop(); } }}
        >
          <span className="mic-control-square" aria-hidden="true" />
          <span>{status === 'stopping' ? voiceCopy.cancel : voiceCopy.stop}</span>
        </button>
      );
    }
  } else {
    action = (
      <button
        type="button"
        className={`mic-control-button${completed ? ' mic-control-button--done' : ''}${failed ? ' mic-control-button--error' : ''}`}
        aria-label={label}
        aria-describedby={unavailable ? reasonId : undefined}
        disabled={unavailable || disabled}
        onClick={() => { if (!fromPress()) voice.start(context); }}
      >
        {completed
          ? <span className="mic-check-wrap" aria-hidden="true"><Icon name="check" size={36} /></span>
          : <Icon name="mic" size={36} />}
      </button>
    );
  }

  const recovered = isSameContext(state.recoveredContext ?? state.listening, context) ? state.recoveredText : null;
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

  // Keep raw model IDs (e.g. hindi-small-ct2) in Settings; show calm human readiness here.
  const usingBrowserFallback = state.recording?.provider === 'browser'
    || (localSpeech.state === 'unavailable' && state.recording?.provider !== 'local');
  const showFallbackTip = localSpeech.state === 'unavailable'
    && state.recording?.provider !== 'local'
    && state.availability === 'available';
  const alternatives = !active && onRecovered ? buildBrowserAlternatives(recording) : [];
  const audioLevel = recording?.audioLevel ?? 0;
  const listeningLive = haloState === 'listening';
  const liveAmplitude = listeningLive
    ? (audioLevel > 0.02 ? audioLevel : recording?.soundDetected ? 0.62 : 0.16)
    : 0;

  const primaryHeadline = failed
    ? failureMessage(recording?.error?.code, recording?.provider)
    : (ours && status === 'completed' && context.kind === 'confirmation' && state.failures > 0
      ? voiceCopy.confirmationRetryHint
      : statusText(recording, reconnecting, processing));

  return (
    <div className="mic-control" data-state={status} data-halo-state={haloState}>
      <div
        className="mic-control-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          if (hold && !hold.locked) voice.cancel();
          if (hold) setHold(null);
          pressStarted.current = false;
          pressEndedAt.current = 0;
        }}
        onContextMenu={(event) => { if (hold) event.preventDefault(); }}
      >
        <WireMicHalo
          state={haloState}
          audioLevel={audioLevel}
          soundDetected={recording?.soundDetected ?? null}
          size={236}
        />
        {holding && <span className="mic-control-lockrail" aria-hidden="true" style={{ transform: `translateY(${hold.dy}px)` }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 15 6-6 6 6" /></svg>
        </span>}
        {(status === 'listening' || reconnecting) && <span className="mic-control-ring" aria-hidden="true" />}
        {action}
      </div>

      {/* Signature 18-dot minimal voice waveform strip */}
      <div className={`mic-equalizer mic-equalizer--${haloState}`} aria-hidden="true">
        {EQUALIZER_BARS.map((weight, idx) => {
          const h = listeningLive
            ? Math.round(6 + weight * liveAmplitude * 24)
            : haloState === 'processing' || haloState === 'connecting'
              ? Math.round(7 + weight * 6)
              : 6;
          return (
            <span
              key={idx}
              className="mic-equalizer-dot"
              style={{
                height: `${h}px`,
                animationDelay: `${idx * 45}ms`,
              }}
            />
          );
        })}
      </div>

      {/* Primary calm status & live region */}
      <p
        className={`mic-control-status${failed ? ' is-error' : ''}`}
        role="status"
        aria-live="polite"
      >
        {primaryHeadline || (!unavailable ? voiceCopy.readyToListen : '')}
      </p>

      <p className="mic-control-hint" aria-hidden={active ? undefined : 'true'}>
        {holding
          ? voiceCopy.holdHint
          : active
            ? ((status === 'listening' || reconnecting) ? voiceCopy.locked : '')
            : unavailable
              ? ''
              : voiceCopy.tapHint}
      </p>

      {(status === 'listening' || reconnecting || status === 'stopping') && recording && (
        <div className="mic-live-meta">
          <span className="mic-control-elapsed">{formatElapsed(recording.elapsedMs)}</span>
          {(status === 'listening' || reconnecting) && recording.soundDetected !== null && (
            <span className={`mic-sound-pill${recording.soundDetected ? ' is-active' : ''}`}>
              {recording.soundDetected ? voiceCopy.soundOn : voiceCopy.soundOff}
            </span>
          )}
        </div>
      )}

      {(status === 'listening' || reconnecting) && !holding && (
        <button type="button" className="mic-control-cancel-link" disabled={disabled} onClick={() => voice.cancel()}>
          {voiceCopy.cancel}
        </button>
      )}

      {(status === 'listening' || reconnecting || status === 'stopping') && recording && (
        <p className="mic-control-transcript" data-testid="mic-transcript">
          {recording.finalText || recording.interimText ? (
            <>
              {recording.finalText && <span className="mic-control-final">{recording.finalText}</span>}
              {recording.interimText && <span className="mic-control-interim"> {recording.interimText}</span>}
            </>
          ) : (
            <span className="mic-control-placeholder">
              {status === 'stopping' && recording.provider === 'local' ? voiceCopy.localProcessing : voiceCopy.listening}
            </span>
          )}
        </p>
      )}

      {reason !== null && !active && (!failed || failureMessage(recording?.error?.code, recording?.provider) !== reason) && (
        <p id={reasonId} className="mic-control-reason">{reason}</p>
      )}

      {recovery}

      {alternatives.length > 0 && onRecovered && (
        <details className="mic-control-alternatives">
          <summary>{voiceCopy.alternativesTitle}</summary>
          <div className="mic-control-alt-list">
            {alternatives.map((alt) => (
              <button
                key={alt}
                type="button"
                className="mic-control-alt-btn"
                disabled={disabled}
                onClick={() => onRecovered(alt)}
              >
                {alt}
              </button>
            ))}
          </div>
        </details>
      )}

      {ours && state.failures >= 2 && (
        <p className="mic-control-emphasis">{voiceCopy.manualEmphasis}</p>
      )}

      {/* Quiet non-technical voice-mode note (raw model IDs stay in Settings). */}
      <p className="mic-engine-caption" data-testid="speech-engine">
        {state.recording?.provider === 'local' || localSpeech.state === 'ready'
          ? voiceCopy.localEngine
          : localSpeech.state === 'loading'
            ? (state.availability === 'unsupported' ? voiceCopy.modelLoadingNoFallback : voiceCopy.modelLoading)
            : voiceCopy.browserEngine}
      </p>
      {usingBrowserFallback && showFallbackTip && (
        <p className="small muted mic-control-fallback-tip">{voiceCopy.browserFallbackTip}</p>
      )}
    </div>
  );
}
