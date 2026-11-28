import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Icon } from '../../components/Icon';
import { formatDate } from '../../i18n';
import { confirmationHi as copy } from '../../i18n/confirmation';
import { hindiOf } from '../../i18n/locale';
import { voiceCopy } from '../../i18n/voice';
import { formatBPReadback, formatDateReadback, formatMonthsReadback } from '../../domain/language/numberToWords';
import type { SpeechSynthesisProvider } from '../../services/speech/contracts';
import { createBrowserSpeechSynthesis, SpeechSynthesisFailure } from '../../services/speech/synthesis';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture } from '../voice/contracts';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import '../../styles/confirmation.css';

type Props = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  synthesis?: SpeechSynthesisProvider;
  voice?: VoiceCapture;
};

export function ConfirmationScreen({ snapshot, controller, synthesis, voice }: Props) {
  const provider = useMemo(() => synthesis ?? createBrowserSpeechSynthesis(), [synthesis]);
  const prompt = snapshot.engine?.activePrompt;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const playbackGeneration = useRef(0);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [playbackUnavailable, setPlaybackUnavailable] = useState(false);
  const [responding, setResponding] = useState(false);
  const [typedAnswer, setTypedAnswer] = useState<{ promptId: string; text: string } | null>(null);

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

  const replay = useCallback(() => {
    if (!sessionId || !spoken || document.hidden) return;
    const generation = ++playbackGeneration.current;
    setPlaybackUnavailable(false);
    provider.speak({ sessionId, language: 'hi-IN', text: spoken }).catch((error: unknown) => {
      if (generation !== playbackGeneration.current) return;
      if (error instanceof SpeechSynthesisFailure && error.code === 'CANCELLED') return;
      setPlaybackUnavailable(true);
    });
  }, [provider, sessionId, spoken]);

  useEffect(() => {
    if (!promptId) return;
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView?.({ block: 'nearest' });
    replay();
    const hide = () => {
      if (!document.hidden) return;
      playbackGeneration.current += 1;
      provider.cancel();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      playbackGeneration.current += 1;
      provider.cancel();
      document.removeEventListener('visibilitychange', hide);
    };
  }, [promptId, provider, replay]);

  useEffect(() => () => clearTimeout(feedbackTimer.current), []);

  if (!prompt || !words) return null;

  const respond = (response: string) => {
    if (responding) return;
    playbackGeneration.current += 1;
    provider.cancel();
    voice?.cancel();
    if (controller.confirm({ ...prompt, response })) {
      setResponding(true);
      feedbackTimer.current = setTimeout(() => setResponding(false), 200);
    }
  };

  return (
    <section className="confirmation-screen" aria-labelledby="confirmation-title">
      <p className="eyebrow">{copy.step}</p>
      <h1 id="confirmation-title" ref={headingRef} tabIndex={-1}>{copy.fieldLabels[prompt.field]}</h1>
      <p className={prompt.field === 'bp' ? 'confirmation-value confirmation-value--bp' : 'confirmation-value'}>{display}</p>
      <p className="confirmation-readback" data-testid="confirmation-readback">{words}</p>
      <PrimaryButton variant="secondary" onClick={replay}>{copy.replay}</PrimaryButton>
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
      {voice && (
        <MicControl voice={voice} context={{ kind: 'confirmation', prompt }} label={voiceCopy.labels.confirmation}
          disabled={responding} onRecovered={(text) => setTypedAnswer({ promptId: prompt.promptId, text })} />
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
