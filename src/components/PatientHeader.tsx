import type { Beneficiary } from '../domain/types';
import { hi } from '../i18n';
import { initial, personName } from '../i18n/names';

export function PatientHeader({ beneficiary }: { beneficiary: Beneficiary }) {
  return <section className="patient-header" aria-label={`${hi.patientId}: ${beneficiary.id}`}>
    <span className="bc-avatar" aria-hidden="true">{initial(beneficiary.name)}</span>
    <div className="patient-header-text">
      <p className="patient-title"><strong>{personName(beneficiary.name)}</strong><span className="patient-code">{beneficiary.id}</span></p>
      <p className="patient-sub">{hi.husband}: {personName(beneficiary.husbandName)} · <b>{hi.house} {beneficiary.householdLabel}</b> · <span className="sr-only">{hi.anc} · </span>ANC-{beneficiary.ancStage}</p>
    </div>
  </section>;
}
