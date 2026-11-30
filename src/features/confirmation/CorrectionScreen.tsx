import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Icon } from '../../components/Icon';
import { confirmationHi as copy } from '../../i18n/confirmation';
import { p0Copy } from '../../i18n/p0';
import { voiceCopy } from '../../i18n/voice';
import { hindiOf, useLang } from '../../i18n/locale';
import type { RequiredField, TargetedParseOrigin } from '../../domain/engineContracts';
import type { SpeechSynthesisProvider } from '../../services/speech/contracts';
import {
  CONFIRMATION_AUTO_ARM_MS,
  CONFIRMATION_TTS_MAX_WAIT_MS,
  setHandsFreeVoiceEnabled,
  useHandsFreeVoice,
} from '../../services/speech/handsFree';
import { SpeechSynthesisFailure } from '../../services/speech/synthesis';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture, VoiceCaptureState } from '../voice/contracts';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { NumericKeypad } from './NumericKeypad';
import '../../styles/confirmation.css';

type Props = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  synthesis?: SpeechSynthesisProvider;
  voice?: VoiceCapture;
};

const subscribeNoop = () => () => {};
const noVoiceState = (): VoiceCaptureState | null => null;
const BUSY_RETRY_MS = 180;
const MAX_BUSY_RETRIES = 6;

function isRequiredField(field: string | null): field is RequiredField {
  return field === 'bp' || field === 'monthsPregnant' || field === 'followUpDate';
}

export function CorrectionScreen(props: Props) {
  const { snapshot } = props;
  if (!isRequiredField(snapshot.editingField) || !snapshot.engine || !snapshot.context) return null;
  return <CorrectionEditor key={`${snapshot.context.sessionId}:${snapshot.editingField}`} {...props} field={snapshot.editingField} />;
}

function CorrectionEditor({ snapshot, controller, field, voice, synthesis }: Props & { field: RequiredField }) {
  useLang();
  const handsFree = useHandsFreeVoice();
  const voiceState = useSyncExternalStore(
    voice?.subscribe ?? subscribeNoop,
    voice?.getState ?? noVoiceState,
    voice?.getState ?? noVoiceState,
  );
  const [text, setText] = useState('');
  const [editingRecovered, setEditingRecovered] = useState(false);
  const [date, setDate] = useState('');
  const [dateError, setDateError] = useState(false);
  const [speakingPromptId, setSpeakingPromptId] = useState<string | null>(null);
  const [autoArmingPromptId, setAutoArmingPromptId] = useState<string | null>(null);
  const typedRef = useRef<HTMLInputElement>(null);
  const lastPrompt = useRef<string | null>(null);
  const playbackGeneration = useRef(0);
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ttsCeilingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const armedPromptIdRef = useRef<string | null>(null);
  const cancelledAutoArmPromptRef = useRef<string | null>(null);
  const engine = snapshot.engine!;
  const request = engine.activeParseRequest;
  const origin: TargetedParseOrigin | null = request?.kind === 'targeted' && request.origin.field === field ? request.origin : null;
  const busy = snapshot.phase === 'processing' || origin === null;
  const manual = snapshot.phase === 'manual_field_entry';
  const value = engine.visit[field];
  const titleIn = (labels: typeof copy) => field === 'bp'
    ? value.state === 'missing' && !snapshot.rejectedConfirmation ? labels.missingBP : labels.invalidBP
    : field === 'monthsPregnant' ? labels.missingMonths : labels.missingDate;
  const title = titleIn(copy);
  // The spoken question is always the Hindi original, whatever the interface language.
  const spokenTitle = titleIn(hindiOf(copy));
  const speak = voice?.speak ?? synthesis?.speak;
  const cancel = voice?.cancel ?? synthesis?.cancel;
  const sessionId = snapshot.context?.sessionId;
  const promptId = origin?.requestId;

  const voiceAvailable = voiceState?.availability === 'available';
  const voiceActive = Boolean(
    voiceState?.recording && ['connecting', 'listening', 'stopping'].includes(voiceState.recording.status),
  );

  const handsFreeRef = useRef(handsFree);
  const originRef = useRef(origin);
  const busyRef = useRef(busy);
  const manualRef = useRef(manual);
  useEffect(() => {
    handsFreeRef.current = handsFree;
    originRef.current = origin;
    busyRef.current = busy;
    manualRef.current = manual;
  }, [busy, handsFree, manual, origin]);

  const clearArmTimer = useCallback(() => {
    if (armTimerRef.current !== undefined) {
      clearTimeout(armTimerRef.current);
      armTimerRef.current = undefined;
    }
  }, []);

  const clearTtsCeiling = useCallback(() => {
    if (ttsCeilingTimerRef.current !== undefined) {
      clearTimeout(ttsCeilingTimerRef.current);
      ttsCeilingTimerRef.current = undefined;
    }
  }, []);

  const scheduleAutoArm = useCallback((targetPromptId: string, generation: number, busyRetriesLeft = MAX_BUSY_RETRIES) => {
    if (generation !== playbackGeneration.current || document.hidden) return;
    if (!handsFreeRef.current || !voice || busyRef.current || manualRef.current) return;
    if (armedPromptIdRef.current === targetPromptId || cancelledAutoArmPromptRef.current === targetPromptId) return;
    if (voice.getState().availability !== 'available') return;
    if (voice.isBusy?.()) {
      if (busyRetriesLeft <= 0) return;
      clearArmTimer();
      armTimerRef.current = setTimeout(() => {
        armTimerRef.current = undefined;
        scheduleAutoArm(targetPromptId, generation, busyRetriesLeft - 1);
      }, BUSY_RETRY_MS);
      return;
    }

    setAutoArmingPromptId(targetPromptId);
    clearArmTimer();
    armTimerRef.current = setTimeout(() => {
      armTimerRef.current = undefined;
      setAutoArmingPromptId((cur) => (cur === targetPromptId ? null : cur));
      if (generation !== playbackGeneration.current || document.hidden) return;
      if (!handsFreeRef.current || busyRef.current || manualRef.current) return;
      if (armedPromptIdRef.current === targetPromptId || cancelledAutoArmPromptRef.current === targetPromptId) return;
      const activeOrigin = originRef.current;
      if (!activeOrigin || activeOrigin.requestId !== targetPromptId) return;
      if (voice.getState().availability !== 'available') return;
      if (voice.isBusy?.()) {
        if (busyRetriesLeft > 0) scheduleAutoArm(targetPromptId, generation, busyRetriesLeft - 1);
        return;
      }
      armedPromptIdRef.current = targetPromptId;
      voice.start({ kind: 'field_answer', origin: activeOrigin });
    }, CONFIRMATION_AUTO_ARM_MS);
  }, [clearArmTimer, voice]);

  useEffect(() => {
    if (voiceActive || !handsFree || manual || busy) {
      clearArmTimer();
      clearTtsCeiling();
      if (voiceActive && promptId) {
        armedPromptIdRef.current = promptId;
      }
    }
  }, [busy, clearArmTimer, clearTtsCeiling, handsFree, manual, promptId, voiceActive]);

  const replay = useCallback(() => {
    if (!speak || !sessionId || !promptId || document.hidden) return;
    clearArmTimer();
    clearTtsCeiling();
    setAutoArmingPromptId(null);
    const generation = ++playbackGeneration.current;
    setSpeakingPromptId(promptId);

    let settled = false;
    const finishAndArm = () => {
      if (settled) return;
      settled = true;
      clearTtsCeiling();
      if (generation !== playbackGeneration.current || document.hidden) return;
      setSpeakingPromptId((cur) => (cur === promptId ? null : cur));
      scheduleAutoArm(promptId, generation);
    };

    if (handsFreeRef.current && voice && !manualRef.current && !busyRef.current) {
      ttsCeilingTimerRef.current = setTimeout(() => {
        ttsCeilingTimerRef.current = undefined;
        if (settled || generation !== playbackGeneration.current || document.hidden) return;
        settled = true;
        setSpeakingPromptId((cur) => (cur === promptId ? null : cur));
        cancel?.();
        scheduleAutoArm(promptId, generation);
      }, CONFIRMATION_TTS_MAX_WAIT_MS);
    }

    void speak({ sessionId, language: 'hi-IN', text: spokenTitle }).then(
      () => {
        finishAndArm();
      },
      (error: unknown) => {
        if (settled || generation !== playbackGeneration.current) return;
        clearTtsCeiling();
        setSpeakingPromptId((cur) => (cur === promptId ? null : cur));
        if (error instanceof SpeechSynthesisFailure && error.code === 'CANCELLED') return;
        // Written question and hands-free mic both stay available when browser TTS is unavailable.
        finishAndArm();
      },
    );
  }, [cancel, clearArmTimer, clearTtsCeiling, promptId, scheduleAutoArm, sessionId, speak, spokenTitle, voice]);

  useEffect(() => {
    if (!promptId || busy || manual || !speak) return;
    let current = true;
    queueMicrotask(() => {
      if (!current || document.hidden || lastPrompt.current === promptId) return;
      lastPrompt.current = promptId;
      replay();
    });
    const onHide = () => {
      if (!document.hidden) return;
      clearArmTimer();
      clearTtsCeiling();
      setSpeakingPromptId(null);
      setAutoArmingPromptId(null);
      playbackGeneration.current += 1;
      cancel?.();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      current = false;
      clearArmTimer();
      clearTtsCeiling();
      playbackGeneration.current += 1;
      cancel?.();
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [promptId, busy, manual, speak, replay, cancel, clearArmTimer, clearTtsCeiling]);

  useEffect(() => () => {
    clearArmTimer();
    clearTtsCeiling();
  }, [clearArmTimer, clearTtsCeiling]);

  const cancelAutoArm = () => {
    clearArmTimer();
    clearTtsCeiling();
    if (promptId) cancelledAutoArmPromptRef.current = promptId;
    setAutoArmingPromptId(null);
    setSpeakingPromptId(null);
  };

  const toggleHandsFree = () => {
    const next = !handsFree;
    handsFreeRef.current = next;
    setHandsFreeVoiceEnabled(next);
    if (!next) {
      cancelAutoArm();
      return;
    }
    cancelledAutoArmPromptRef.current = null;
    armedPromptIdRef.current = null;
    if (promptId && !voiceActive && !manual && !busy && speakingPromptId !== promptId) {
      scheduleAutoArm(promptId, playbackGeneration.current);
    }
  };

  const placeholder = field === 'bp' ? copy.bpPlaceholder : field === 'monthsPregnant' ? copy.monthsPlaceholder : copy.datePlaceholder;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    cancelAutoArm();
    if (!origin || busy) return;
    void controller.submitCorrection(text, 'typed', origin);
  };
  const submitDate = (event: FormEvent) => {
    event.preventDefault();
    cancelAutoArm();
    if (!date) { setDateError(true); return; }
    if (origin && !busy) void controller.submitCorrection(date, 'keypad', origin);
  };

  const showAutoArmBanner = Boolean(
    promptId
    && autoArmingPromptId === promptId
    && handsFree
    && !manual
    && !busy
    && voice
    && voiceAvailable
    && !voiceActive,
  );
  const showSpeakingBanner = Boolean(
    !showAutoArmBanner
    && promptId
    && speakingPromptId === promptId
    && handsFree
    && !manual
    && !busy
    && voice
    && voiceAvailable
    && !voiceActive,
  );

  return (
    <section className="correction-screen" aria-labelledby="correction-title">
      <p className="eyebrow">{copy.step}</p>
      {voice && voiceAvailable && !manual && (
        <div className="confirmation-handsfree-bar">
          <button
            type="button"
            className={`confirmation-handsfree-pill${handsFree ? ' is-active' : ''}`}
            role="switch"
            aria-checked={handsFree}
            aria-label={p0Copy.assistant.handsFreeLabel}
            data-testid="correction-handsfree-toggle"
            onClick={toggleHandsFree}
          >
            <span className="confirmation-handsfree-dot" aria-hidden="true" />
            <span>{p0Copy.assistant.handsFreeLabel}</span>
            <span className="confirmation-handsfree-state">
              {handsFree ? p0Copy.assistant.handsFreeOn : p0Copy.assistant.handsFreeOff}
            </span>
          </button>
        </div>
      )}
      <h1 id="correction-title" tabIndex={-1}>{title}</h1>
      {speak && !manual && (
        <PrimaryButton
          variant="secondary"
          disabled={busy}
          onClick={() => {
            cancelledAutoArmPromptRef.current = null;
            armedPromptIdRef.current = null;
            replay();
          }}
        >
          {copy.replay}
        </PrimaryButton>
      )}
      <p className="small muted">{manual ? copy.keypadMode : copy.inputMode}</p>
      {value.state === 'ambiguous' && <p className="correction-error" role="alert"><Icon name="alert" />{copy.ambiguous}</p>}
      {value.state !== 'ambiguous' && (value.state === 'invalid' || snapshot.error === 'INVALID_CORRECTION') && (
        <p className="correction-error" role="alert"><Icon name="alert" />{value.state === 'invalid' ? copy.invalid : copy.correctionFailed}</p>
      )}
      {snapshot.correctionAttempts[field] > 0 && <p className="small muted" role="status">{copy.attempts(snapshot.correctionAttempts[field])}</p>}
      {value.evidence.length > 0 && <details className="correction-evidence">
        <summary>{copy.evidence}</summary>
        {value.evidence.map((item, index) => <p key={`${index}:${item}`}>{item}</p>)}
      </details>}
      {showSpeakingBanner && (
        <div className="confirmation-autoarm-banner confirmation-autoarm-banner--speaking" data-testid="correction-speaking" aria-live="polite">
          <span className="confirmation-autoarm-dot" aria-hidden="true" />
          <span className="confirmation-autoarm-text">{copy.handsFreeCorrectionSpeaking}</span>
          <button type="button" className="confirmation-autoarm-cancel" onClick={cancelAutoArm}>
            {copy.handsFreeStop}
          </button>
        </div>
      )}
      {showAutoArmBanner && (
        <div className="confirmation-autoarm-banner" data-testid="correction-autoarm" aria-live="polite">
          <span className="confirmation-autoarm-dot" aria-hidden="true" />
          <span className="confirmation-autoarm-text">{copy.handsFreeCorrectionArming}</span>
          <button type="button" className="confirmation-autoarm-cancel" onClick={cancelAutoArm}>
            {copy.handsFreeStop}
          </button>
        </div>
      )}
      {voice && origin && (
        <MicControl voice={voice} context={{ kind: 'field_answer', origin }} label={voiceCopy.labels.correction}
          disabled={busy} recoveryOnly={manual} onRecovered={(recovered) => {
            cancelAutoArm();
            setText(recovered);
            setEditingRecovered(true);
          }} />
      )}
      {field === 'followUpDate' && origin !== null && (
        <div className="correction-quick-dates" role="group" aria-label={copy.quickDatesLabel}>
          {copy.quickDateOptions.map((option) => (
            <button
              key={option.label}
              type="button"
              className="correction-quick-date-btn"
              disabled={busy}
              onClick={() => { cancelAutoArm(); void controller.submitCorrection(option.phrase, 'typed', origin); }}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {manual && <>
        <p className="correction-help">{copy.fallback}</p>
        {field === 'followUpDate' ? <form className="date-correction" onSubmit={submitDate} noValidate>
          <label htmlFor="follow-up-date">{copy.date}</label>
          <input id="follow-up-date" type="date" min={engine.visit.visitDate} value={date} disabled={busy}
            onChange={(event) => { setDate(event.target.value); setDateError(false); }} />
          {dateError && <p className="correction-error" role="alert">{copy.incompleteDate}</p>}
          <p className="small muted">{copy.dateHint}</p>
          <PrimaryButton type="submit" disabled={busy}>{copy.dateSubmit}</PrimaryButton>
        </form> : <NumericKeypad field={field} disabled={busy}
          onSubmit={(answer) => { if (origin) void controller.submitCorrection(answer, 'keypad', origin); }} />}
      </>}
      {(!manual || editingRecovered) && (
        <form className="typed-correction" onSubmit={submit} noValidate>
          <label htmlFor="targeted-answer">{copy.correctionText}</label>
          <input ref={typedRef} id="targeted-answer" type="text" value={text} placeholder={placeholder} disabled={busy}
            onFocus={cancelAutoArm}
            onChange={(event) => { cancelAutoArm(); setText(event.target.value); }} />
          <PrimaryButton type="submit" disabled={busy}>{copy.submitCorrection}</PrimaryButton>
        </form>
      )}
      {!manual && <>
        <PrimaryButton variant="secondary" disabled={busy}
          onClick={() => { cancelAutoArm(); if (snapshot.context) controller.useManualControl(snapshot.context); }}>
          {field === 'followUpDate' ? copy.dateManual : copy.manual}
        </PrimaryButton>
        {field !== 'followUpDate' && <p className="small muted">{copy.manualHelp}</p>}
      </>}
    </section>
  );
}
