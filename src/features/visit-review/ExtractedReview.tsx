import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { captureCopy, inputModeLabels } from '../../i18n/capture';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { ClinicalFieldCards } from './ClinicalFieldCards';
import '../../styles/capture.css';

type ExtractedReviewProps = { snapshot: VisitWorkflowSnapshot; controller: VisitController };

export function ExtractedReview({ snapshot, controller }: ExtractedReviewProps) {
  const context = snapshot.context;
  const engine = snapshot.engine;
  if (!context || !engine) return null;
  return (
    <section className="capture-extracted">
      <p className="eyebrow">{captureCopy.extractionStep}</p>
      <h1 tabIndex={-1}>{captureCopy.extractedHeading}</h1>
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
