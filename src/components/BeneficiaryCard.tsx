import type { Beneficiary } from '../domain/types';
import { formatDate, hi } from '../i18n';
import { Icon } from './Icon';

export function BeneficiaryCard({ beneficiary, onSelect }: { beneficiary: Beneficiary; onSelect: (id: string) => void }) {
  return <button type="button" className="beneficiary-card" data-beneficiary-id={beneficiary.id} onClick={() => onSelect(beneficiary.id)}>
    <span className="patient-title"><strong>{beneficiary.name}</strong><span className="small patient-code">{beneficiary.id}</span></span>
    <span>{hi.husband}: {beneficiary.husbandName}</span>
    <span className="household"><Icon name="home" size={20}/><span>{hi.house} {beneficiary.householdLabel}</span></span>
    <span className="anc-label">{hi.anc} · ANC-{beneficiary.ancStage}</span>
    <span className="card-footer"><span className="due-date"><Icon name="calendar" size={18}/><span>{hi.due}: {formatDate(beneficiary.dueDate)}</span></span><span className="card-select">{hi.select}</span></span>
  </button>;
}
