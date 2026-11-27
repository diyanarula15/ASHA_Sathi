import { Icon } from '../../components/Icon';
import { PrimaryButton } from '../../components/PrimaryButton';
import { ReviewFlag } from '../../components/ReviewFlag';
import { isISODate } from '../../domain/date';
import { formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { reviewCopy } from '../../i18n/review';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import '../../styles/review.css';

type SessionReceiptProps = { snapshot: VisitWorkflowSnapshot; controller: VisitController; onReturn: () => void };

/** Session-only confirmation; it deliberately claims no durable save, sync or verification. */
export function SessionReceipt({ snapshot, onReturn }: SessionReceiptProps) {
  const { receipt, beneficiary } = snapshot;
  if (!receipt) return null;
  const visit = receipt.visit;
  const followUp = visit.followUpDate.value;
  return (
    <section className="review-screen session-receipt" aria-labelledby="receipt-title">
      <p className="eyebrow">{reviewCopy.receiptStep}</p>
      <h1 id="receipt-title" tabIndex={-1}>{reviewCopy.receiptHeading}</h1>
      <p className="receipt-notice" role="status"><Icon name="check" /><span>{reviewCopy.sessionOnly}</span></p>

      <section className="review-identity" aria-labelledby="receipt-patient-title">
        <h2 id="receipt-patient-title">{reviewCopy.patientHeading}</h2>
        {beneficiary ? <>
          <p><strong>{beneficiary.name}</strong></p>
          <p>{hi.husband}: {beneficiary.husbandName}</p>
          <p className="icon-row"><Icon name="home" size={20} /><span>{hi.house} {beneficiary.householdLabel}</span></p>
          <p className="small">{hi.anc} · ANC-{beneficiary.ancStage}</p>
        </> : <p>{visit.beneficiaryId}</p>}
        <p className="small">{reviewCopy.visitId}: <span className="patient-code">{visit.id}</span></p>
      </section>

      <dl className="receipt-facts">
        <div>
          <dt>{captureCopy.labels.bp}</dt>
          <dd>{visit.bp.value ? `${visit.bp.value.systolic} / ${visit.bp.value.diastolic}` : hi.unknown}</dd>
        </div>
        <div>
          <dt>{captureCopy.labels.monthsPregnant}</dt>
          <dd>{visit.monthsPregnant.value === null ? hi.unknown : `${visit.monthsPregnant.value} ${captureCopy.months}`}</dd>
        </div>
        <div>
          <dt>{captureCopy.labels.followUpDate}</dt>
          <dd>{followUp === null ? hi.unknown : isISODate(followUp) ? formatDate(followUp) : followUp}</dd>
        </div>
      </dl>

      {visit.flags.map((flag) => <ReviewFlag key={flag.code} flag={flag} />)}
      {visit.flags.length > 0 && <p className="small muted">{reviewCopy.flagNote}</p>}

      <div className="button-stack">
        <PrimaryButton onClick={onReturn}>{reviewCopy.returnToday}</PrimaryButton>
      </div>
    </section>
  );
}
