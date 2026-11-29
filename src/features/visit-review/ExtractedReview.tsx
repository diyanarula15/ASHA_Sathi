import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import type { ClinicalField } from '../../domain/engineContracts';
import { hi } from '../../i18n';
import { captureCopy, inputModeLabels } from '../../i18n/capture';
import { p0Copy } from '../../i18n/p0';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { ClinicalFieldCards } from './ClinicalFieldCards';
import '../../styles/capture.css';

type ExtractedReviewProps = { snapshot: VisitWorkflowSnapshot; controller: VisitController };

const CLINICAL_FIELDS = new Set<ClinicalField>(['bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven']);

export function ExtractedReview({ snapshot, controller }: ExtractedReviewProps) {
  const context = snapshot.context;
  const engine = snapshot.engine;
  if (!context || !engine) return null;
  const correctionRequest = snapshot.correctionMeta?.request;
  const jumpFields = correctionRequest
    ? correctionRequest.fields.filter((f): f is ClinicalField => CLINICAL_FIELDS.has(f as ClinicalField))
    : [];
  return (
    <section className="capture-extracted">
      <p className="eyebrow">{captureCopy.extractionStep}</p>
      <h1 tabIndex={-1}>{captureCopy.extractedHeading}</h1>
      {correctionRequest && (
        <section className="field-card extracted-correction-banner" aria-label={p0Copy.correction.sectionHeading}>
          <p className="small">
            <strong>{p0Copy.correction.fieldsLabel}:</strong>{' '}
            {correctionRequest.fields.map((f) => captureCopy.labels[f]).join(', ')}
          </p>
          <p className="small muted">
            <strong>{p0Copy.correction.reasonLabel}:</strong> {correctionRequest.reason}
          </p>
          {jumpFields.length > 0 && (
            <div className="extracted-correction-jumps">
              {jumpFields.map((field) => (
                <button
                  key={field}
                  type="button"
                  className="capture-chip"
                  onClick={() => controller.editField(field, context)}
                >
                  {captureCopy.labels[field]} {hi.fixField}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      <p className="capture-input-mode">
        <span>{captureCopy.inputMode}: </span>
        <StatusLabel tone={snapshot.inputMode === 'sample' ? 'amber' : 'neutral'}>{inputModeLabels[snapshot.inputMode]}</StatusLabel>
      </p>
      <p className="capture-candidate-help">{captureCopy.candidateHelp}</p>
      <details className="capture-evidence">
        <summary>{captureCopy.transcriptSource}</summary>
        <p>{engine.visit.transcript}</p>
      </details>
      <ClinicalFieldCards engine={engine} onEdit={(field) => controller.editField(field, context)} />
      <div className="button-stack">
        <PrimaryButton onClick={() => controller.continue(context)}>{captureCopy.continue}</PrimaryButton>
        <PrimaryButton variant="secondary" onClick={() => controller.returnToCapture(context)}>
          {captureCopy.changeTranscript}
        </PrimaryButton>
      </div>
    </section>
  );
}
