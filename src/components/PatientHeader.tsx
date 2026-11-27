import type { Beneficiary } from '../domain/types';
import { hi } from '../i18n';
import { Icon } from './Icon';

export function PatientHeader({ beneficiary }: { beneficiary: Beneficiary }) {
  return <section className="patient-header" aria-label={`${hi.patientId}: ${beneficiary.id}`}>
    <div className="patient-title"><strong>{beneficiary.name}</strong><span className="small patient-code">{beneficiary.id}</span></div>
    <p>{hi.husband}: {beneficiary.husbandName}</p>
    <p className="icon-row"><Icon name="home" size={20}/><span>{hi.house} {beneficiary.householdLabel}</span></p>
    <p className="small">{hi.anc} · ANC-{beneficiary.ancStage}</p>
  </section>;
}
