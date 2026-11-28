import type { Beneficiary, Visit } from '../../domain/types';
import { BeneficiaryCard } from '../../components/BeneficiaryCard';
import { hi } from '../../i18n';
import { personName } from '../../i18n/names';

export function DueList({ beneficiaries, savedVisits, onSelect }: {
  beneficiaries: readonly Beneficiary[];
  savedVisits: readonly Visit[];
  onSelect: (id: string) => void;
}) {
  const isDone = (beneficiary: Beneficiary) => savedVisits.some((visit) => visit.beneficiaryId === beneficiary.id && visit.ancStage === beneficiary.ancStage);
  const done = beneficiaries.filter(isDone).length;
  const next = beneficiaries.find((beneficiary) => !isDone(beneficiary));
  const total = beneficiaries.length;
  return <>
    <section className="today-hero" aria-labelledby="today-heading">
      <h1 id="today-heading" tabIndex={-1}>{hi.todayHeading}</h1>
      <p className="today-count"><span className="today-count-big">{done}</span><span className="today-count-total"> / {total}</span><span className="sr-only"> {hi.todayDone}</span></p>
      <div className="today-progress" role="progressbar" aria-label={hi.todayDone} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      {next
        ? <button type="button" className="today-next" onClick={() => onSelect(next.id)}>
            <span>{hi.nextVisit} · <b>{personName(next.name)}</b>, {hi.house} {next.householdLabel}</span>
            <span className="today-next-go" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg></span>
          </button>
        : <p className="today-next">{hi.allDone}</p>}
    </section>
    <p className="list-title">{hi.todayHelp}</p>
    <div className="beneficiary-list">
      {beneficiaries.map((beneficiary) => <BeneficiaryCard
        key={beneficiary.id}
        beneficiary={beneficiary}
        completed={isDone(beneficiary)}
        verified={savedVisits.some((visit) => visit.beneficiaryId === beneficiary.id && visit.ancStage === beneficiary.ancStage && visit.verificationStatus === 'verified')}
        onSelect={onSelect}
      />)}
    </div>
  </>;
}
