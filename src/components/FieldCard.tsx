import type { FieldState } from '../domain/types';
import { hi } from '../i18n';
import { StatusLabel } from './StatusLabel';

/** Presentational foundation only: the domain must supply the real field state. */
export function FieldCard({ label, englishLabel, value, state }: { label: string; englishLabel?: string; value: string | null; state: FieldState }) {
  const tone = state === 'confirmed' ? 'teal' : state === 'invalid' ? 'coral' : state === 'missing' ? 'neutral' : 'amber';
  return <section className="field-card"><h2>{label}</h2>{englishLabel && <p className="english" lang="en">{englishLabel}</p>}<p className="field-value">{value ?? hi.unknown}</p><StatusLabel tone={tone}>{hi.fieldStates[state]}</StatusLabel></section>;
}
