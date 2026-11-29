import { useEffect } from 'react';
import { Icon } from '../../components/Icon';
import { PrimaryButton } from '../../components/PrimaryButton';
import { ReviewFlag } from '../../components/ReviewFlag';
import { WireframeAccent } from '../../components/WireframeAccent';
import { isISODate } from '../../domain/date';
import type { Visit } from '../../domain/types';
import { formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { personName } from '../../i18n/names';
import { formatSavedTime, persistenceCopy } from '../../i18n/persistence';
import { reviewCopy } from '../../i18n/review';
import { hindiOf } from '../../i18n/locale';
import type { SpeechSynthesisProvider } from '../../services/speech/contracts';
import { playEarcon } from '../../services/speech/earcons';
import type { SyncState } from '../../services/sync';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { ShareSummaryAction } from './ShareSummaryAction';
import { VisitSyncStatus } from './VisitHistory';
import '../../styles/review.css';

type SessionReceiptProps = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  currentVisit?: Visit;
  synthesis?: SpeechSynthesisProvider;
  sync?: SyncState;
  canSync?: boolean;
  onRetry?: () => void;
  onDetails?: (id: string) => void;
  onReturn: () => void;
};

export function SessionReceipt({ snapshot, currentVisit, synthesis, sync, canSync, onRetry, onDetails, onReturn }: SessionReceiptProps) {
  const { receipt, beneficiary } = snapshot;
  const durable = receipt?.storage === 'localStorage';
  const visit = durable ? currentVisit : receipt?.visit;
  const announcementSession = durable && visit ? receipt.sessionId : null;
  useEffect(() => {
    if (!announcementSession) return;
    navigator.vibrate?.([14, 36, 20]);
    playEarcon('save');
  }, [announcementSession]);
  useEffect(() => {
    if (!announcementSession || !synthesis) return;
    let cancelled = false;
    // Defer playback so a setup immediately cleaned up by Strict Mode cannot speak.
    queueMicrotask(() => {
      if (!cancelled && !document.hidden) void synthesis.speak({
        // Spoken text stays Hindi whatever the interface language is.
        sessionId: announcementSession, language: 'hi-IN', text: hindiOf(persistenceCopy).saved,
      }).catch(() => {});
    });
    return () => { cancelled = true; synthesis.cancel(); };
  }, [announcementSession, synthesis]);
  if (!visit) return null;
  const followUp = visit.followUpDate.value;
  return (
    <section className="review-screen session-receipt" aria-labelledby="receipt-title">
      {durable ? (
        <div className="receipt-notice receipt-notice--wire" role="status">
          <WireframeAccent variant="header-grid" />
          <Icon name="check" />
          <h1 id="receipt-title" tabIndex={-1}>{persistenceCopy.saved}</h1>
        </div>
      ) : (
        <>
          <p className="eyebrow">{reviewCopy.receiptStep}</p>
          <h1 id="receipt-title" tabIndex={-1}>{reviewCopy.receiptHeading}</h1>
          <p className="receipt-notice receipt-notice--wire" role="status">
            <WireframeAccent variant="header-grid" />
            <Icon name="check" />
            <span>{reviewCopy.sessionOnly}</span>
          </p>
        </>
      )}

      <section className="review-identity" aria-labelledby="receipt-patient-title">
        <h2 id="receipt-patient-title">{reviewCopy.patientHeading}</h2>
        {beneficiary ? <>
          <p><strong>{personName(beneficiary.name)}</strong></p>
          <p>{hi.husband}: {personName(beneficiary.husbandName)}</p>
          <p className="icon-row"><Icon name="home" size={20} /><span>{hi.house} {beneficiary.householdLabel}</span></p>
          <p className="small">{hi.anc} · ANC-{beneficiary.ancStage}</p>
        </> : <p>{visit.beneficiaryId}</p>}
        <p className="small">{reviewCopy.visitId}: <span className="patient-code">{visit.id}</span></p>
        {visit.savedAt && <p className="small">{persistenceCopy.savedAt} <time dateTime={visit.savedAt}>{formatSavedTime(visit.savedAt)}</time></p>}
      </section>

      {durable && sync && onRetry && <VisitSyncStatus visit={visit} sync={sync} canSync={Boolean(canSync)} onRetry={onRetry} />}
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
        <ShareSummaryAction visit={visit} beneficiary={beneficiary ?? undefined} />
        {durable && onDetails && <PrimaryButton variant="secondary" onClick={() => onDetails(visit.id)}>{persistenceCopy.openDetails}</PrimaryButton>}
      </div>
    </section>
  );
}
