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
  const showEnglish = Boolean(englishLabel && englishLabel.trim().toLowerCase() !== label.trim().toLowerCase());
  return (
    <section className="field-card capture-field-card" aria-labelledby={headingId} data-field-state={state}>
      <div className="capture-field-row">
        <div className="capture-field-main">
          <div className="capture-field-title-wrap">
            <h2 id={headingId} className="capture-field-label">{label}</h2>
            {showEnglish && <p className="english capture-field-english" lang="en">{englishLabel}</p>}
          </div>
          <div className="capture-field-body">
            {children ?? (
              <p className={`field-value${value === null ? ' field-value--empty' : ''}`}>{value ?? hi.unknown}</p>
            )}
          </div>
          <div className="capture-field-footer">
            <StatusLabel tone={tone}><Icon name={icon} size={13} />{hi.fieldStates[state]}</StatusLabel>
          </div>
        </div>
        {onEdit && (
          <button type="button" className="capture-field-edit" aria-label={editFieldLabel(label)} onClick={onEdit}>
            {captureCopy.edit}
          </button>
        )}
      </div>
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
