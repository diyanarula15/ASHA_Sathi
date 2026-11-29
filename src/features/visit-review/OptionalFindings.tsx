import type { OptionalField } from '../../domain/engineContracts';
import type { Field, ReportedFinding } from '../../domain/types';
import {
  captureCopy, evidenceLabel, findingContextLabels, findingLabel,
  medicineStatusLabels, symptomStatusLabels,
} from '../../i18n/capture';
import '../../styles/capture.css';

type OptionalFindingsProps = { field: OptionalField; value: Field<string[]> };

function statusText(field: OptionalField, finding: ReportedFinding): string {
  if (finding.status === 'absent' && finding.concept === 'all_symptoms_absent') return captureCopy.noSymptoms;
  if (finding.status === 'absent' && finding.concept === 'all_medicines_absent') return captureCopy.noMedicines;
  return (field === 'symptoms' ? symptomStatusLabels : medicineStatusLabels)[finding.status];
}

/** Read-only rendering of authoritative per-concept findings, including non-affirmative contexts. */
export function OptionalFindings({ field, value }: OptionalFindingsProps) {
  if (value.findings === undefined) {
    if (value.value === null) return <p className="capture-unknown">{captureCopy.unknown}</p>;
    if (value.value.length === 0) return <p className="capture-unknown">{captureCopy.legacyAbsence}</p>;
    return (
      <ul className="capture-findings">
        {value.value.map((concept) => (
          <li key={concept} className="capture-finding" data-finding-concept={concept} data-finding-status="present">
            <strong>{findingLabel(concept)}</strong>
            <p>{field === 'symptoms' ? symptomStatusLabels.present : medicineStatusLabels.present}</p>
          </li>
        ))}
      </ul>
    );
  }
  if (value.findings.length === 0) return <p className="capture-unknown">{captureCopy.unknown}</p>;
  return (
    <ul className="capture-findings">
      {value.findings.map((finding) => (
        <li
          key={finding.concept}
          className={`capture-finding capture-finding--${finding.status}`}
          data-finding-concept={finding.concept}
          data-finding-status={finding.status}
        >
          <div className="capture-finding-line">
            <strong className="capture-finding-name">{findingLabel(finding.concept)}</strong>
            <p className="capture-finding-status">
              <span aria-hidden="true">{finding.status === 'present' ? '✓' : finding.status === 'absent' ? '−' : '?'}</span>
              <span>{statusText(field, finding)}</span>
            </p>
          </div>
          {findingContextLabels[finding.context] && <p className="small muted">{findingContextLabels[finding.context]}</p>}
          {finding.evidence.length > 0 && (
            <details className="capture-evidence">
              <summary aria-label={evidenceLabel(findingLabel(finding.concept))}>{captureCopy.sourceText}</summary>
              <ul className="capture-evidence-list">
                {finding.evidence.map((text, index) => <li key={`${index}:${text}`}><p>{text}</p></li>)}
              </ul>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
