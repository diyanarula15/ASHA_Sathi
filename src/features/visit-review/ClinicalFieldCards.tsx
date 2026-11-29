import type { EngineState } from '../../domain/confirmation';
import type { ClinicalField } from '../../domain/engineContracts';
import type { Visit } from '../../domain/types';
import { isISODate } from '../../domain/date';
import { FieldCard } from '../../components/FieldCard';
import { formatDate } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { OptionalFindings } from './OptionalFindings';

type VisitFieldCardsProps = {
  visit: Visit;
  onEdit?: (field: ClinicalField) => void;
  showNotes?: boolean;
  notesAcknowledged?: boolean;
};

type ClinicalFieldCardsProps = Omit<VisitFieldCardsProps, 'visit' | 'notesAcknowledged'> & { engine: EngineState };

export function ClinicalFieldCards({ engine, ...props }: ClinicalFieldCardsProps) {
  return <VisitFieldCards {...props} visit={engine.visit} notesAcknowledged={engine.acknowledgement?.notes === true} />;
}

export function VisitFieldCards({ visit, onEdit, showNotes = true, notesAcknowledged = false }: VisitFieldCardsProps) {
  const bp = visit.bp.value;
  const months = visit.monthsPregnant.value;
  const date = visit.followUpDate.value;
  const edit = (field: ClinicalField) => onEdit ? () => onEdit(field) : undefined;
  const hasFindingEvidence = (findings?: readonly { evidence: readonly string[] }[]) =>
    Boolean(findings?.some((f) => f.evidence.length > 0));
  return (
    <div className="capture-field-list">
      <FieldCard
        label={captureCopy.labels.bp}
        englishLabel={captureCopy.englishLabels.bp}
        value={bp ? `${bp.systolic} / ${bp.diastolic}` : null}
        state={visit.bp.state}
        evidence={visit.bp.evidence}
        onEdit={edit('bp')}
      />
      <FieldCard
        label={captureCopy.labels.monthsPregnant}
        englishLabel={captureCopy.englishLabels.monthsPregnant}
        value={months === null ? null : `${months} ${captureCopy.months}`}
        state={visit.monthsPregnant.state}
        evidence={visit.monthsPregnant.evidence}
        onEdit={edit('monthsPregnant')}
      />
      <FieldCard
        label={captureCopy.labels.followUpDate}
        englishLabel={captureCopy.englishLabels.followUpDate}
        value={date === null ? null : isISODate(date) ? formatDate(date) : date}
        state={visit.followUpDate.state}
        evidence={visit.followUpDate.evidence}
        onEdit={edit('followUpDate')}
      />
      <FieldCard
        label={captureCopy.labels.symptoms}
        englishLabel={captureCopy.englishLabels.symptoms}
        state={visit.symptoms.state}
        evidence={hasFindingEvidence(visit.symptoms.findings) ? undefined : visit.symptoms.evidence}
        onEdit={edit('symptoms')}
      >
        <OptionalFindings field="symptoms" value={visit.symptoms} />
      </FieldCard>
      <FieldCard
        label={captureCopy.labels.medicinesGiven}
        englishLabel={captureCopy.englishLabels.medicinesGiven}
        state={visit.medicinesGiven.state}
        evidence={hasFindingEvidence(visit.medicinesGiven.findings) ? undefined : visit.medicinesGiven.evidence}
        onEdit={edit('medicinesGiven')}
      >
        <OptionalFindings field="medicinesGiven" value={visit.medicinesGiven} />
      </FieldCard>
      {showNotes && (
        <FieldCard
          label={captureCopy.labels.notes}
          englishLabel={captureCopy.englishLabels.notes}
          value={visit.notes || null}
          state={notesAcknowledged ? 'confirmed' : visit.notes ? 'needs_confirmation' : 'missing'}
          evidence={visit.transcript ? [visit.transcript] : undefined}
        />
      )}
    </div>
  );
}
