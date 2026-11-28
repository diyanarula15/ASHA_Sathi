import { useState, type FormEvent } from 'react';
import { FieldCard } from '../../components/FieldCard';
import { Icon } from '../../components/Icon';
import { PrimaryButton } from '../../components/PrimaryButton';
import { captureCopy, evidenceLabel, findingContextLabels, findingLabel } from '../../i18n/capture';
import { confirmationHi } from '../../i18n/confirmation';
import { hindiChoiceLabel, optionalChoices, optionalQuestion, reviewCopy } from '../../i18n/review';
import type { FindingResolution, OptionalClarification, OptionalField, TargetedParseOrigin } from '../../domain/engineContracts';
import type { VisitController, VisitSessionContext, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { OptionalFindings } from './OptionalFindings';
import '../../styles/review.css';

type OptionalReviewProps = { snapshot: VisitWorkflowSnapshot; controller: VisitController };

const OPTIONAL_FIELDS: readonly OptionalField[] = ['symptoms', 'medicinesGiven'];

/** Optional symptoms and medicines; every value, flag and clarification comes from the controller snapshot. */
export function OptionalReview({ snapshot, controller }: OptionalReviewProps) {
  const { context, engine } = snapshot;
  if (!context || !engine) return null;
  const busy = snapshot.phase === 'processing';
  const interactive = snapshot.phase === 'reviewing_optional' && snapshot.editingField === null;
  const request = engine.activeParseRequest;
  const clarifications = snapshot.summary?.optionalClarifications ?? [];

  return (
    <section className="review-screen optional-review" aria-labelledby="optional-title">
      <p className="eyebrow">{reviewCopy.optionalStep}</p>
      <h1 id="optional-title" tabIndex={-1}>{reviewCopy.optionalHeading}</h1>
      <p className="english" lang="en">{reviewCopy.optionalEnglish}</p>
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
              onEdit={() => { controller.editField(field, context); }}
            >
              <OptionalFindings field={field} value={value} />
              {field === 'medicinesGiven' && value.state === 'missing' && snapshot.editingField !== field && (
                <p className="small muted">{reviewCopy.missingMedicineQuestion}</p>
              )}
              {snapshot.editingField === field && (
                <OptionalCorrection field={field} origin={origin} busy={busy} context={context} controller={controller} />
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

      <NotesEditor key={engine.visit.notes} notes={engine.visit.notes} context={context} controller={controller} editable={interactive} />

      {snapshot.error === 'OPTIONAL_UNRESOLVED' && (
        <p className="capture-error" role="alert"><Icon name="alert" />{reviewCopy.optionalUnresolved}</p>
      )}
      <div className="button-stack">
        <PrimaryButton disabled={!interactive} onClick={() => { controller.continue(context); }}>{reviewCopy.continue}</PrimaryButton>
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

function OptionalCorrection({ field, origin, busy, context, controller }: {
  field: OptionalField;
  origin: TargetedParseOrigin | null;
  busy: boolean;
  context: VisitSessionContext;
  controller: VisitController;
}) {
  const [text, setText] = useState('');
  const inputId = `${field}-correction`;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!origin || busy) return;
    void controller.submitCorrection(text, 'typed', origin);
  };
  return (
    <form className="typed-correction review-correction" onSubmit={submit} noValidate>
      <label htmlFor={inputId}>{confirmationHi.correctionText}</label>
      <input id={inputId} type="text" value={text} disabled={busy || !origin} onChange={(event) => setText(event.target.value)} />
      <PrimaryButton type="submit" disabled={busy || !origin}>{confirmationHi.submitCorrection}</PrimaryButton>
      <PrimaryButton variant="secondary" disabled={busy} onClick={() => { controller.cancelEdit(context); }}>
        {reviewCopy.cancelEdit}
      </PrimaryButton>
    </form>
  );
}

function NotesEditor({ notes, context, controller, editable }: {
  notes: string;
  context: VisitSessionContext;
  controller: VisitController;
  editable: boolean;
}) {
  const [text, setText] = useState(notes);
  return (
    <div className="review-notes">
      <label htmlFor="visit-notes">{reviewCopy.notesLabel}</label>
      {/* Blur fires before any Continue/back tap, so an edited note is never silently dropped. */}
      <textarea id="visit-notes" value={text} disabled={!editable} onChange={(event) => setText(event.target.value)}
        onBlur={() => { if (editable && text !== notes) controller.editNotes(text, context); }} />
      <PrimaryButton variant="secondary" disabled={!editable || text === notes}
        onClick={() => { controller.editNotes(text, context); }}>
        {reviewCopy.notesUpdate}
      </PrimaryButton>
    </div>
  );
}
