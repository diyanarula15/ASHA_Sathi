import { useEffect, useState, type FormEvent } from 'react';
import { FieldCard } from '../../components/FieldCard';
import { Icon } from '../../components/Icon';
import { PrimaryButton } from '../../components/PrimaryButton';
import { captureCopy, evidenceLabel, findingContextLabels, findingLabel } from '../../i18n/capture';
import { confirmationHi } from '../../i18n/confirmation';
import { useLang } from '../../i18n/locale';
import { hindiChoiceLabel, optionalChoices, optionalQuestion, reviewCopy } from '../../i18n/review';
import { voiceCopy } from '../../i18n/voice';
import type { FindingResolution, OptionalClarification, OptionalField, TargetedParseOrigin } from '../../domain/engineContracts';
import { OPTIONAL_HANDOFF_MS, useHandsFreeVoice } from '../../services/speech/handsFree';
import { MicControl } from '../voice/MicControl';
import type { VoiceCapture } from '../voice/contracts';
import type { VisitController, VisitSessionContext, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { OptionalFindings } from './OptionalFindings';
import '../../styles/review.css';

type OptionalReviewProps = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  voice?: VoiceCapture;
  /** True only when the current visit was launched via the hands-free VoiceAssistant flow. */
  handsFreeAutoAdvance?: boolean;
  onCancelHandsFree?: () => void;
};

const OPTIONAL_FIELDS: readonly OptionalField[] = ['symptoms', 'medicinesGiven'];

function toggleCorrectionPhrase(current: string, phrase: string, exclusivePhrases: readonly string[]): string {
  if (exclusivePhrases.includes(phrase)) {
    return current.trim() === phrase ? '' : phrase;
  }
  let cleaned = current;
  for (const exclusive of exclusivePhrases) {
    if (cleaned.trim() === exclusive) cleaned = '';
  }
  const index = cleaned.indexOf(phrase);
  if (index >= 0) {
    const before = cleaned.slice(0, index).replace(/[\s।.,;?!]+$/u, '');
    const after = cleaned.slice(index + phrase.length).replace(/^[\s।.,;?!]+/u, '');
    return [before, after].filter(Boolean).join('। ');
  }
  const trimmed = cleaned.trimEnd();
  if (!trimmed) return phrase;
  return /[.।,?!;\n]$/u.test(trimmed) ? `${trimmed} ${phrase}` : `${trimmed}। ${phrase}`;
}

/** Optional symptoms and medicines; every value, flag and clarification comes from the controller snapshot. */
export function OptionalReview({
  snapshot,
  controller,
  voice,
  handsFreeAutoAdvance = false,
  onCancelHandsFree,
}: OptionalReviewProps) {
  useLang();
  const handsFree = useHandsFreeVoice();
  const { context, engine } = snapshot;
  const baseNotes = engine?.visit.notes ?? '';
  const noteKey = `${context?.sessionId ?? ''}:${baseNotes}`;
  const [noteDraft, setNoteDraft] = useState(() => ({ key: noteKey, text: baseNotes }));
  const [cancelledSession, setCancelledSession] = useState<string | null>(null);
  const busy = snapshot.phase === 'processing';
  const interactive = snapshot.phase === 'reviewing_optional' && snapshot.editingField === null;
  const clarifications = snapshot.summary?.optionalClarifications ?? [];
  const shouldAutoAdvance = Boolean(
    context
    && engine
    && handsFreeAutoAdvance
    && handsFree
    && snapshot.inputMode === 'browser'
    && interactive
    && !busy
    && clarifications.length === 0
    && cancelledSession !== context.sessionId,
  );

  useEffect(() => {
    if (!shouldAutoAdvance || !context) return;
    const timer = setTimeout(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      controller.continue(context);
    }, OPTIONAL_HANDOFF_MS);
    return () => { clearTimeout(timer); };
  }, [context, controller, shouldAutoAdvance]);

  if (!context || !engine) return null;
  const draftNotes = noteDraft.key === noteKey ? noteDraft.text : baseNotes;
  const request = engine.activeParseRequest;
  const stopAutoAdvance = () => {
    setCancelledSession(context.sessionId);
    onCancelHandsFree?.();
  };

  return (
    <section className="review-screen optional-review" aria-labelledby="optional-title">
      <p className="eyebrow">{reviewCopy.optionalStep}</p>
      <h1 id="optional-title" tabIndex={-1}>{reviewCopy.optionalHeading}</h1>
      <p className="english" lang="en">{reviewCopy.optionalEnglish}</p>
      {shouldAutoAdvance && (
        <div className="capture-autoarm-banner" data-testid="optional-handoff" role="status" aria-live="polite">
          <span className="capture-autoarm-dot" aria-hidden="true" />
          <span className="capture-autoarm-text">{reviewCopy.handsFreeOptionalBanner}</span>
          <button type="button" className="capture-autoarm-cancel" onClick={stopAutoAdvance}>
            {reviewCopy.handsFreeCancel}
          </button>
        </div>
      )}
      <p className="small muted">{reviewCopy.optionalHelp}</p>
      {busy && <p className="capture-processing" role="status">{captureCopy.processing}</p>}

      <div className="capture-field-list">
        {OPTIONAL_FIELDS.map((field) => {
          const value = engine.visit[field];
          const origin = request?.kind === 'targeted' && snapshot.editingField === field && request.origin.field === field
            ? request.origin : null;
          return (
            <FieldCard
              key={field}
              label={captureCopy.labels[field]}
              englishLabel={captureCopy.englishLabels[field]}
              state={value.state}
              onEdit={() => { stopAutoAdvance(); controller.editField(field, context); }}
            >
              <OptionalFindings field={field} value={value} />
              {field === 'medicinesGiven' && value.state === 'missing' && snapshot.editingField !== field && (
                <p className="small muted">{reviewCopy.missingMedicineQuestion}</p>
              )}
              {snapshot.editingField === field && (
                <OptionalCorrection field={field} origin={origin} busy={busy} error={snapshot.error} context={context} controller={controller} voice={voice} />
              )}
            </FieldCard>
          );
        })}
      </div>

      {clarifications.length > 0 && (
        <section className="review-clarifications" aria-labelledby="clarifications-title">
          <h2 id="clarifications-title">{reviewCopy.clarificationHeading}</h2>
          <p className="small muted">{reviewCopy.clarificationHelp}</p>
          {clarifications.map((item) => {
            const current = engine.visit[item.field].findings?.find((finding) => finding.concept === item.concept);
            return (
              <ClarificationCard
                key={`${item.field}:${item.concept}`}
                item={item}
                context={context}
                controller={controller}
                fieldVersion={engine.visit[item.field].version}
                unresolved={current?.status === 'unresolved'}
                disabled={!interactive}
              />
            );
          })}
        </section>
      )}

      <NotesEditor
        notes={engine.visit.notes}
        text={draftNotes}
        onTextChange={(value) => { stopAutoAdvance(); setNoteDraft({ key: noteKey, text: value }); }}
        context={context}
        controller={controller}
        editable={interactive}
      />

      {snapshot.error === 'OPTIONAL_UNRESOLVED' && (
        <p className="capture-error" role="alert"><Icon name="alert" />{reviewCopy.optionalUnresolved}</p>
      )}
      <div className="button-stack">
        <PrimaryButton
          disabled={!interactive}
          onClick={() => {
            setCancelledSession(context.sessionId);
            if (draftNotes !== engine.visit.notes) controller.editNotes(draftNotes, context);
            controller.continue(context);
          }}
        >
          {reviewCopy.continue}
        </PrimaryButton>
      </div>
    </section>
  );
}

function ClarificationCard({ item, context, controller, fieldVersion, unresolved, disabled }: {
  item: OptionalClarification;
  context: VisitSessionContext;
  controller: VisitController;
  fieldVersion: number;
  unresolved: boolean;
  disabled: boolean;
}) {
  const label = findingLabel(item.concept);
  const question = optionalQuestion(item.field, label);
  const contextLabel = findingContextLabels[item.context];
  return (
    <article className="review-clarification" data-finding-concept={item.concept} data-finding-field={item.field}>
      <p><strong>{label}</strong></p>
      <p className="icon-row"><Icon name="alert" size={18} /><span>{question}</span></p>
      {contextLabel && <p className="small muted">{contextLabel}</p>}
      {unresolved && <p className="review-unresolved"><Icon name="alert" size={18} /><span>{reviewCopy.stillUnresolved}</span></p>}
      {item.evidence.length > 0 && (
        <details className="capture-evidence">
          <summary aria-label={evidenceLabel(label)}>{captureCopy.sourceText}</summary>
          <ul className="capture-evidence-list">
            {item.evidence.map((text, index) => <li key={`${index}:${text}`}><p>{text}</p></li>)}
          </ul>
        </details>
      )}
      <div className="review-choice-row" role="group" aria-label={question}>
        {optionalChoices[item.field].map(([resolution, choiceLabel]: readonly [FindingResolution, string]) => (
          <PrimaryButton
            key={resolution}
            variant="secondary"
            disabled={disabled}
            onClick={() => {
              controller.resolveFinding({
                ...context, field: item.field, fieldVersion, concept: item.concept,
                // The controller parses the Hindi choice label as typed evidence, so it is sent in Hindi.
                resolution, source: 'typed', evidence: hindiChoiceLabel(item.field, resolution) ?? choiceLabel,
              });
            }}
          >
            {choiceLabel}
          </PrimaryButton>
        ))}
      </div>
    </article>
  );
}

function OptionalCorrection({ field, origin, busy, error, context, controller, voice }: {
  field: OptionalField;
  origin: TargetedParseOrigin | null;
  busy: boolean;
  error: VisitWorkflowSnapshot['error'];
  context: VisitSessionContext;
  controller: VisitController;
  voice?: VoiceCapture;
}) {
  const [text, setText] = useState('');
  const inputId = `${field}-correction`;
  const options = reviewCopy.quickOptions[field];
  const exclusivePhrases = options.filter((option) => option.exclusive).map((option) => option.phrase);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!origin || busy) return;
    void controller.submitCorrection(text, 'typed', origin);
  };
  return (
    <>
      {voice && origin && (
        <MicControl
          voice={voice}
          context={{ kind: 'field_answer', origin }}
          label={voiceCopy.labels.correction}
          disabled={busy}
          onRecovered={(recovered) => setText(recovered)}
        />
      )}
      <div className="capture-quick-chips optional-quick-chips" role="group" aria-label={reviewCopy.quickOptionsLabel}>
        {options.map((option) => {
          const active = text.includes(option.phrase);
          return (
            <button
              key={option.id}
              type="button"
              className="capture-chip"
              aria-pressed={active}
              disabled={busy || !origin}
              onClick={() => setText((current) => toggleCorrectionPhrase(current, option.phrase, exclusivePhrases))}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {(error === 'INVALID_CORRECTION' || error === 'PARSE_FAILED') && (
        <p className="capture-error" role="alert"><Icon name="alert" />{confirmationHi.correctionFailed}</p>
      )}
      <form className="typed-correction review-correction" onSubmit={submit} noValidate>
        <label htmlFor={inputId}>{confirmationHi.correctionText}</label>
        <input id={inputId} type="text" value={text} disabled={busy || !origin} onChange={(event) => setText(event.target.value)} />
        <PrimaryButton type="submit" disabled={busy || !origin}>{confirmationHi.submitCorrection}</PrimaryButton>
        <PrimaryButton variant="secondary" disabled={busy} onClick={() => { controller.cancelEdit(context); }}>
          {reviewCopy.cancelEdit}
        </PrimaryButton>
      </form>
    </>
  );
}

function NotesEditor({ notes, text, onTextChange, context, controller, editable }: {
  notes: string;
  text: string;
  onTextChange: (value: string) => void;
  context: VisitSessionContext;
  controller: VisitController;
  editable: boolean;
}) {
  return (
    <div className="review-notes">
      <label htmlFor="visit-notes">{reviewCopy.notesLabel}</label>
      {/* Blur fires before any Continue/back tap, and Continue also flushes unsaved edits directly. */}
      <textarea id="visit-notes" value={text} disabled={!editable} onChange={(event) => onTextChange(event.target.value)}
        onBlur={() => { if (editable && text !== notes) controller.editNotes(text, context); }} />
      <PrimaryButton variant="secondary" disabled={!editable || text === notes}
        onClick={() => { controller.editNotes(text, context); }}>
        {reviewCopy.notesUpdate}
      </PrimaryButton>
    </div>
  );
}
