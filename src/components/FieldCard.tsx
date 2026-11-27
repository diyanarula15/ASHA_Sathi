import { useId, type ReactNode } from 'react';
import type { FieldState } from '../domain/types';
import { hi } from '../i18n';
import { captureCopy, editFieldLabel, evidenceLabel } from '../i18n/capture';
import { Icon } from './Icon';
import { StatusLabel } from './StatusLabel';
import '../styles/capture.css';

type FieldCardProps = {
  label: string;
  englishLabel?: string;
  value?: string | null;
  state: FieldState;
  evidence?: readonly string[];
  children?: ReactNode;
  onEdit?: () => void;
};

/** Domain state supplies the status; this component never validates or confirms a value. */
export function FieldCard({ label, englishLabel, value = null, state, evidence, children, onEdit }: FieldCardProps) {
  const headingId = useId();
  const tone = state === 'confirmed' ? 'teal' : state === 'invalid' ? 'coral' : state === 'missing' ? 'neutral' : 'amber';
  const icon = state === 'confirmed' ? 'check' : state === 'missing' ? 'document' : 'alert';
  return (
    <section className="field-card capture-field-card" aria-labelledby={headingId} data-field-state={state}>
      <div className="capture-field-heading">
        <div>
          <h2 id={headingId}>{label}</h2>
          {englishLabel && <p className="english" lang="en">{englishLabel}</p>}
        </div>
        {onEdit && (
          <button type="button" className="capture-field-edit" aria-label={editFieldLabel(label)} onClick={onEdit}>
            {captureCopy.edit}
          </button>
        )}
      </div>
      {children ?? <p className="field-value">{value ?? hi.unknown}</p>}
      <StatusLabel tone={tone}><Icon name={icon} size={18} />{hi.fieldStates[state]}</StatusLabel>
      {evidence && evidence.length > 0 && (
        <details className="capture-evidence">
          <summary aria-label={evidenceLabel(label)}>{captureCopy.sourceText}</summary>
          <ul className="capture-evidence-list">
            {evidence.map((text, index) => <li key={`${index}:${text}`}><p>{text}</p></li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
