import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { Icon } from '../../components/Icon';
import { confirmationHi as copy } from '../../i18n/confirmation';
import { voiceCopy } from '../../i18n/voice';
import { hindiOf, useLang } from '../../i18n/locale';
import type { RequiredField, TargetedParseOrigin } from '../../domain/engineContracts';
import type { SpeechSynthesisProvider } from '../../services/speech/contracts';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture } from '../voice/contracts';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { NumericKeypad } from './NumericKeypad';
import '../../styles/confirmation.css';

type Props = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  synthesis?: SpeechSynthesisProvider;
  voice?: VoiceCapture;
};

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
  const [text, setText] = useState('');
  const [editingRecovered, setEditingRecovered] = useState(false);
  const [date, setDate] = useState('');
  const [dateError, setDateError] = useState(false);
  const typedRef = useRef<HTMLInputElement>(null);
  const lastPrompt = useRef<string | null>(null);
  const engine = snapshot.engine!;
  const request = engine.activeParseRequest;
  const origin: TargetedParseOrigin | null = request?.kind === 'targeted' && request.origin.field === field ? request.origin : null;
  const busy = snapshot.phase === 'processing' || origin === null;
  const manual = snapshot.phase === 'manual_field_entry';
  const value = engine.visit[field];
  const titleIn = (text: typeof copy) => field === 'bp'
    ? value.state === 'missing' && !snapshot.rejectedConfirmation ? text.missingBP : text.invalidBP
    : field === 'monthsPregnant' ? text.missingMonths : text.missingDate;
  const title = titleIn(copy);
  // The spoken question is always the Hindi original, whatever the interface language.
  const spokenTitle = titleIn(hindiOf(copy));
  const speak = voice?.speak ?? synthesis?.speak;
  const cancel = voice?.cancel ?? synthesis?.cancel;
  const sessionId = snapshot.context?.sessionId;
  const promptId = origin?.requestId;
  const replay = useCallback(() => {
    if (!speak || !sessionId || document.hidden) return;
    void speak({ sessionId, language: 'hi-IN', text: spokenTitle }).catch(() => {
      // The written question and every answer control remain available.
    });
  }, [speak, sessionId, spokenTitle]);

  useEffect(() => {
    if (!promptId || busy || manual || !speak) return;
    let current = true;
    queueMicrotask(() => {
      if (!current || document.hidden || lastPrompt.current === promptId) return;
      lastPrompt.current = promptId;
      replay();
    });
    const onHide = () => { if (document.hidden) cancel?.(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      current = false;
      cancel?.();
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [promptId, busy, manual, speak, replay, cancel]);
  const placeholder = field === 'bp' ? copy.bpPlaceholder : field === 'monthsPregnant' ? copy.monthsPlaceholder : copy.datePlaceholder;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!origin || busy) return;
    void controller.submitCorrection(text, 'typed', origin);
  };
  const submitDate = (event: FormEvent) => {
    event.preventDefault();
    if (!date) { setDateError(true); return; }
    if (origin && !busy) void controller.submitCorrection(date, 'keypad', origin);
  };

  return (
    <section className="correction-screen" aria-labelledby="correction-title">
      <p className="eyebrow">{copy.step}</p>
      <h1 id="correction-title" tabIndex={-1}>{title}</h1>
      {speak && !manual && <PrimaryButton variant="secondary" disabled={busy} onClick={replay}>{copy.replay}</PrimaryButton>}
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
      {voice && origin && (
        <MicControl voice={voice} context={{ kind: 'field_answer', origin }} label={voiceCopy.labels.correction}
          disabled={busy} recoveryOnly={manual} onRecovered={(recovered) => {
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
              onClick={() => { void controller.submitCorrection(option.phrase, 'typed', origin); }}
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
            onChange={(event) => setText(event.target.value)} />
          <PrimaryButton type="submit" disabled={busy}>{copy.submitCorrection}</PrimaryButton>
        </form>
      )}
      {!manual && <>
        <PrimaryButton variant="secondary" disabled={busy}
          onClick={() => { if (snapshot.context) controller.useManualControl(snapshot.context); }}>
          {field === 'followUpDate' ? copy.dateManual : copy.manual}
        </PrimaryButton>
        {field !== 'followUpDate' && <p className="small muted">{copy.manualHelp}</p>}
      </>}
    </section>
  );
}
