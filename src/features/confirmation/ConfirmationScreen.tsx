import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Icon } from '../../components/Icon';
import { formatDate } from '../../i18n';
import { confirmationHi as copy } from '../../i18n/confirmation';
import { hindiOf } from '../../i18n/locale';
import { voiceCopy } from '../../i18n/voice';
import { formatBPReadback, formatDateReadback, formatMonthsReadback } from '../../domain/language/numberToWords';
import type { SpeechSynthesisProvider } from '../../services/speech/contracts';
import { CONFIRMATION_AUTO_ARM_MS, useHandsFreeVoice } from '../../services/speech/handsFree';
import { createBrowserSpeechSynthesis, SpeechSynthesisFailure } from '../../services/speech/synthesis';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture, VoiceCaptureState } from '../voice/contracts';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import '../../styles/confirmation.css';

type Props = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  synthesis?: SpeechSynthesisProvider;
  voice?: VoiceCapture;
};

const subscribeNoop = () => () => {};
const noVoiceState = (): VoiceCaptureState | null => null;

export function ConfirmationScreen({ snapshot, controller, synthesis, voice }: Props) {
  const provider = useMemo(() => synthesis ?? createBrowserSpeechSynthesis(), [synthesis]);
  const handsFree = useHandsFreeVoice();
  const voiceState = useSyncExternalStore(
    voice?.subscribe ?? subscribeNoop,
    voice?.getState ?? noVoiceState,
    voice?.getState ?? noVoiceState,
  );
  const prompt = snapshot.engine?.activePrompt;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const playbackGeneration = useRef(0);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const armedPromptIdRef = useRef<string | null>(null);
  const cancelledAutoArmPromptRef = useRef<string | null>(null);
  const [playbackUnavailable, setPlaybackUnavailable] = useState(false);
  const [responding, setResponding] = useState(false);
  const [autoArmingPromptId, setAutoArmingPromptId] = useState<string | null>(null);
  const [typedAnswer, setTypedAnswer] = useState<{ promptId: string; text: string } | null>(null);

  const handsFreeRef = useRef(handsFree);
  const promptRef = useRef(prompt);
  useEffect(() => {
    handsFreeRef.current = handsFree;
    promptRef.current = prompt;
  }, [handsFree, prompt]);

  let words = '';
  // What is spoken: always the Hindi original, even when the written readback is in English.
  let spoken = '';
  let display = '';
  if (prompt && snapshot.engine) {
    const visit = snapshot.engine.visit;
    if (prompt.field === 'bp' && visit.bp.value) {
      const readback = formatBPReadback(visit.bp.value);
      words = copy.bpQuestion(readback);
      spoken = hindiOf(copy).bpQuestion(readback);
      display = `${visit.bp.value.systolic} / ${visit.bp.value.diastolic}`;
    } else if (prompt.field === 'monthsPregnant' && visit.monthsPregnant.value !== null) {
      const readback = formatMonthsReadback(visit.monthsPregnant.value);
      words = copy.otherQuestion(readback);
      spoken = hindiOf(copy).otherQuestion(readback);
      display = String(visit.monthsPregnant.value);
    } else if (prompt.field === 'followUpDate' && visit.followUpDate.value) {
      const readback = formatDateReadback(visit.followUpDate.value);
      words = copy.otherQuestion(readback);
      spoken = hindiOf(copy).otherQuestion(readback);
      display = formatDate(visit.followUpDate.value);
    }
  }
  const promptId = prompt?.promptId;
  const sessionId = prompt?.sessionId;

  const voiceAvailable = voiceState?.availability === 'available';
  const voiceActive = Boolean(
    voiceState?.recording && ['connecting', 'listening', 'stopping'].includes(voiceState.recording.status),
  );

  const clearArmTimer = useCallback(() => {
    if (armTimerRef.current !== undefined) {
      clearTimeout(armTimerRef.current);
      armTimerRef.current = undefined;
    }
  }, []);

  // Cancel any pending auto-arm immediately if the user manually starts the mic or disables hands-free.
  useEffect(() => {
    if (voiceActive || !handsFree) {
      clearArmTimer();
      if (voiceActive && promptId) {
        armedPromptIdRef.current = promptId;
      }
    }
  }, [clearArmTimer, handsFree, promptId, voiceActive]);

  const replay = useCallback(() => {
    if (!sessionId || !spoken || !promptId || document.hidden) return;
    clearArmTimer();
    setAutoArmingPromptId(null);
    const generation = ++playbackGeneration.current;
    setPlaybackUnavailable(false);
    provider.speak({ sessionId, language: 'hi-IN', text: spoken }).then(
      () => {
        if (generation !== playbackGeneration.current || document.hidden) return;
        if (!handsFreeRef.current || !voice) return;
        if (armedPromptIdRef.current === promptId || cancelledAutoArmPromptRef.current === promptId) return;
        const currentVoice = voice.getState();
        if (currentVoice.availability !== 'available' || voice.isBusy?.()) return;

        // Show subtle pre-roll banner during the echo-tail silence buffer, then arm the mic once.
        setAutoArmingPromptId(promptId);
        armTimerRef.current = setTimeout(() => {
          armTimerRef.current = undefined;
          setAutoArmingPromptId((cur) => (cur === promptId ? null : cur));
          if (generation !== playbackGeneration.current || document.hidden) return;
          if (!handsFreeRef.current) return;
          if (armedPromptIdRef.current === promptId || cancelledAutoArmPromptRef.current === promptId) return;
          const activePrompt = promptRef.current;
          if (!activePrompt || activePrompt.promptId !== promptId) return;
          if (voice.getState().availability !== 'available' || voice.isBusy?.()) return;
          armedPromptIdRef.current = promptId;
          voice.start({ kind: 'confirmation', prompt: activePrompt });
        }, CONFIRMATION_AUTO_ARM_MS);
      },
      (error: unknown) => {
        if (generation !== playbackGeneration.current) return;
        if (error instanceof SpeechSynthesisFailure && error.code === 'CANCELLED') return;
        setPlaybackUnavailable(true);
      },
    );
  }, [clearArmTimer, promptId, provider, sessionId, spoken, voice]);

  useEffect(() => {
    if (!promptId) return;
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView?.({ block: 'nearest' });
    replay();
    const hide = () => {
      if (!document.hidden) return;
      clearArmTimer();
      setAutoArmingPromptId(null);
      playbackGeneration.current += 1;
      provider.cancel();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      clearArmTimer();
      playbackGeneration.current += 1;
      provider.cancel();
      document.removeEventListener('visibilitychange', hide);
    };
  }, [clearArmTimer, promptId, provider, replay]);

  useEffect(() => () => {
    clearTimeout(feedbackTimer.current);
    clearArmTimer();
  }, [clearArmTimer]);

  if (!prompt || !words) return null;

  const cancelAutoArm = () => {
    clearArmTimer();
    cancelledAutoArmPromptRef.current = prompt.promptId;
    setAutoArmingPromptId(null);
  };

  const respond = (response: string) => {
    if (responding) return;
    cancelAutoArm();
    playbackGeneration.current += 1;
    provider.cancel();
    voice?.cancel();
    if (controller.confirm({ ...prompt, response })) {
      setResponding(true);
      feedbackTimer.current = setTimeout(() => setResponding(false), 200);
    }
  };

  const showAutoArmBanner = Boolean(
    autoArmingPromptId === prompt.promptId
    && handsFree
    && voice
    && voiceAvailable
    && !voiceActive,
  );

  return (
    <section className="confirmation-screen" aria-labelledby="confirmation-title">
      <p className="eyebrow">{copy.step}</p>
      <h1 id="confirmation-title" ref={headingRef} tabIndex={-1}>{copy.fieldLabels[prompt.field]}</h1>
      <p className={prompt.field === 'bp' ? 'confirmation-value confirmation-value--bp' : 'confirmation-value'}>{display}</p>
      <p className="confirmation-readback" data-testid="confirmation-readback">{words}</p>
      <PrimaryButton
        variant="secondary"
        onClick={() => {
          cancelledAutoArmPromptRef.current = null;
          armedPromptIdRef.current = null;
          replay();
        }}
      >
        {copy.replay}
      </PrimaryButton>
      <p className="confirmation-speech-note" role="status">
        {playbackUnavailable ? copy.writtenFallback : copy.writtenHelp}
      </p>
      <p>{copy.noAutomaticConfirmation}</p>
      <div className="confirmation-actions">
        <PrimaryButton disabled={responding} onClick={() => respond('हाँ')}>
          <Icon name="check" />{copy.correct}
        </PrimaryButton>
        <PrimaryButton variant="secondary" disabled={responding} onClick={() => respond('नहीं')}>
          {copy.change}
        </PrimaryButton>
      </div>
      {showAutoArmBanner && (
        <div className="confirmation-autoarm-banner" data-testid="confirmation-autoarm" aria-live="polite">
          <span className="confirmation-autoarm-dot" aria-hidden="true" />
          <span className="confirmation-autoarm-text">{copy.handsFreeArming}</span>
          <button type="button" className="confirmation-autoarm-cancel" onClick={cancelAutoArm}>
            {copy.handsFreeStop}
          </button>
        </div>
      )}
      {voice && (
        <MicControl voice={voice} context={{ kind: 'confirmation', prompt }} label={voiceCopy.labels.confirmation}
          disabled={responding} onRecovered={(text) => { cancelAutoArm(); setTypedAnswer({ promptId: prompt.promptId, text }); }} />
      )}
      {typedAnswer?.promptId === prompt.promptId && (
        <form className="typed-correction" onSubmit={(event) => {
          event.preventDefault();
          respond(typedAnswer.text);
        }}>
          <label htmlFor="typed-confirmation-answer">{copy.typedResponse}</label>
          <input id="typed-confirmation-answer" type="text" value={typedAnswer.text} disabled={responding}
            onChange={(event) => setTypedAnswer({ promptId: prompt.promptId, text: event.target.value })} />
          <PrimaryButton type="submit" disabled={responding}>{copy.submitTypedResponse}</PrimaryButton>
        </form>
      )}
    </section>
  );
}
