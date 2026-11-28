import type { Beneficiary, Visit } from '../../domain/types';
import { BeneficiaryCard } from '../../components/BeneficiaryCard';
import { en, hi } from '../../i18n';

export function DueList({ beneficiaries, savedVisits, onSelect }: {
  beneficiaries: readonly Beneficiary[];
  savedVisits: readonly Visit[];
  onSelect: (id: string) => void;
}) {
  return <>
    <div className="section-heading">
      <p className="eyebrow" lang="en">{en.dueList}</p>
      <h1 tabIndex={-1}>{hi.todayHeading}</h1>
      <p className="today-helper">{hi.todayHelp}</p>
      <p className="list-count">{beneficiaries.length} {hi.beneficiaryCount} · {hi.anc}</p>
    </div>
    <div className="beneficiary-list">
      {beneficiaries.map((beneficiary) => <BeneficiaryCard
        key={beneficiary.id}
        beneficiary={beneficiary}
        completed={savedVisits.some((visit) => visit.beneficiaryId === beneficiary.id && visit.ancStage === beneficiary.ancStage)}
        verified={savedVisits.some((visit) => visit.beneficiaryId === beneficiary.id && visit.ancStage === beneficiary.ancStage && visit.verificationStatus === 'verified')}
        onSelect={onSelect}
      />)}
    </div>
  </>;
}
