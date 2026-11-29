import { useId } from 'react';
import {
  formatPatientMemory,
  type OptionalComparison,
  type PatientMemory,
  type VisitComparison,
} from '../domain/patientMemory';
import { formatDate } from '../i18n';
import { captureCopy, findingLabel } from '../i18n/capture';
import { useLang } from '../i18n/locale';
import { p0Copy } from '../i18n/p0';
import { PrimaryButton } from './PrimaryButton';
import { StatusLabel } from './StatusLabel';

export type PatientMemoryCardProps = {
  memory: PatientMemory;
  comparison?: VisitComparison | null;
  title?: string;
  emptyText?: string;
  compact?: boolean;
  speaking?: boolean;
  onSpeak?: (text: string) => void;
  onStopSpeak?: () => void;
};

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function formatOptionalList(items: readonly string[] | null): string {
  if (items === null) return p0Copy.memory.unknown;
  if (items.length === 0) return p0Copy.memory.noneReported;
  return items.map(findingLabel).join(', ');
}

function unknownComparisonNote(label: string, item: OptionalComparison): string | null {
  if (item.status !== 'prior_only_current_unknown') return null;
  const prior = item.previous && item.previous.length > 0
    ? item.previous.map(findingLabel).join(', ')
    : p0Copy.memory.noneReported;
  return `${label}: ${p0Copy.memory.currentUnknownPrefix} ${prior}`;
}

/** Read-only longitudinal context card derived strictly from confirmed saved visits. */
export function PatientMemoryCard({
  memory,
  comparison = null,
  title,
  emptyText,
  compact = false,
  speaking = false,
  onSpeak,
  onStopSpeak,
}: PatientMemoryCardProps) {
  const lang = useLang();
  const headingId = useId();
  const heading = title ?? p0Copy.memory.heading;

  if (memory.visitCount === 0 || !memory.latest) {
    return (
      <section className="field-card" data-testid="patient-memory" aria-labelledby={headingId}>
        <h2 id={headingId}>{heading}</h2>
        <p className="small muted">{emptyText ?? p0Copy.memory.firstVisit}</p>
      </section>
    );
  }

  const { latest } = memory;
  const { spokenHindi } = formatPatientMemory(memory, lang, comparison);
  const bpText = latest.bp ? `${latest.bp.systolic} / ${latest.bp.diastolic}` : p0Copy.memory.unknown;
  const monthsText = latest.monthsPregnant !== null
    ? `${latest.monthsPregnant} ${captureCopy.months}`
    : p0Copy.memory.unknown;
  const followUpText = latest.followUpDate ? formatDate(latest.followUpDate) : p0Copy.memory.unknown;
  const symptomUnknown = comparison ? unknownComparisonNote(p0Copy.memory.symptoms, comparison.symptoms) : null;
  const medicineUnknown = comparison ? unknownComparisonNote(p0Copy.memory.medicines, comparison.medicinesGiven) : null;
  const recentBp = !compact && memory.bpHistory.length > 1 ? memory.bpHistory.slice(-4) : [];

  return (
    <section className="field-card" data-testid="patient-memory" aria-labelledby={headingId}>
      <div className="capture-field-heading">
        <h2 id={headingId}>{heading}</h2>
        <StatusLabel tone="neutral">
          <span className="patient-memory-badge">
            <time dateTime={latest.visitDate}>{formatDate(latest.visitDate)}</time> · ANC-{latest.ancStage}
            {(latest.revision ?? 1) > 1 && <> · {`r${latest.revision}`}</>}
          </span>
        </StatusLabel>
      </div>
      <p className="small">{p0Copy.memory.confirmedBp}: {bpText} · {p0Copy.memory.months}: {monthsText}</p>
      <p className="small">{p0Copy.memory.followUp}: {followUpText}</p>
      <p className="small">{p0Copy.memory.symptoms}: {formatOptionalList(latest.symptoms)}</p>
      <p className="small">{p0Copy.memory.medicines}: {formatOptionalList(latest.medicinesGiven)}</p>
      {comparison?.bpDelta && (
        <p className="small">
          <StatusLabel tone="neutral">
            {p0Copy.memory.comparisonTitle} ({formatDate(comparison.previousVisitDate)}):{' '}
            {signed(comparison.bpDelta.systolicDelta)} / {signed(comparison.bpDelta.diastolicDelta)}
          </StatusLabel>
        </p>
      )}
      {!comparison?.bpDelta && comparison?.bpUnconfirmed && (
        <p className="small muted">{p0Copy.memory.bpUnconfirmed}</p>
      )}
      {symptomUnknown && <p className="small muted">{symptomUnknown}</p>}
      {medicineUnknown && <p className="small muted">{medicineUnknown}</p>}
      {recentBp.length > 0 && (
        <details className="capture-evidence" open>
          <summary>{p0Copy.memory.bpTrend}</summary>
          <ul className="capture-evidence-list">
            {recentBp.map((point) => (
              <li key={point.visitId}>
                <p className="small">
                  <time dateTime={point.visitDate}>{formatDate(point.visitDate)}</time> · ANC-{point.ancStage} ·{' '}
                  {point.systolic}/{point.diastolic}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {onSpeak && (
        <div className="capture-evidence">
          <PrimaryButton
            variant="secondary"
            onClick={() => (speaking ? onStopSpeak?.() : onSpeak(spokenHindi))}
          >
            {speaking ? p0Copy.memory.stopListening : p0Copy.memory.listen}
          </PrimaryButton>
        </div>
      )}
    </section>
  );
}
