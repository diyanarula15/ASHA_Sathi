import { useEffect, useState } from 'react';
import type { Visit } from '../../domain/types';
import { formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { anmCopy as copy } from '../../i18n/anm';
import { intlLocale } from '../../i18n/locale';
import { personName } from '../../i18n/names';
import type { LocalVisitRepository, PersistedSnapshot } from '../../services/persistence/contracts';
import { getVerificationFingerprint } from '../../services/persistence/schema';
import { selectRemoteVisits } from '../../services/persistence/selectors';
import { VisitFieldCards } from '../visit-review/ClinicalFieldCards';
import '../../styles/anm.css';
import '../../styles/review.css';

type Selection = { visitId: string; revision: number; expectedGeneration: number; expectedFingerprint: string };

type AnmDashboardProps = {
  repository: LocalVisitRepository;
  snapshot: PersistedSnapshot;
  onReturn: () => void;
  onReset?: () => void;
};

function savedTime(value: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value));
}

function oldestFirst(left: Visit, right: Visit): number {
  const dateOrder = Date.parse(left.savedAt!) - Date.parse(right.savedAt!);
  return dateOrder || left.id.localeCompare(right.id);
}

export function AnmDashboard({ repository, snapshot, onReturn, onReset }: AnmDashboardProps) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [operation, setOperation] = useState<'idle' | 'processing' | 'failed'>('idle');
  const [announcement, setAnnouncement] = useState('');
  const generation = repository.getGeneration();
  const remoteVisits = selectRemoteVisits(snapshot);
  const selectedVisit = selection && selection.expectedGeneration === generation
    ? remoteVisits.find((visit) => visit.id === selection.visitId && visit.revision === selection.revision
      && getVerificationFingerprint(visit) === selection.expectedFingerprint)
    : undefined;

  const selectedVisitId = selectedVisit?.id;
  useEffect(() => {
    document.getElementById(selectedVisitId ? 'anm-detail-title' : 'anm-list-title')?.focus();
  }, [selectedVisitId]);

  useEffect(() => {
    if (selection && selection.expectedGeneration !== repository.getGeneration()) {
      setSelection(null);
      setOperation('idle');
      setAnnouncement('');
    }
  }, [repository, selection, generation]);

  const verifiedVisits = remoteVisits.filter((visit) => visit.verificationStatus === 'verified')
    .sort(oldestFirst);
  const pending = remoteVisits.filter((visit) => visit.syncStatus === 'synced' && visit.verificationStatus === 'pending');
  const flaggedPending = pending.filter((visit) => visit.flags.length > 0).sort(oldestFirst);
  const otherPending = pending.filter((visit) => visit.flags.length === 0).sort(oldestFirst);

  const openVisit = (visit: Visit) => {
    setSelection({
      visitId: visit.id,
      revision: visit.revision,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(visit),
    });
    setOperation('idle');
    setAnnouncement('');
  };

  const verify = () => {
    if (!selection || !selectedVisit || operation === 'processing' || selectedVisit.verificationStatus === 'verified') return;
    setOperation('processing');
    setAnnouncement('');
    const result = repository.verifyVisit({
      visitId: selection.visitId,
      revision: selection.revision,
      expectedGeneration: selection.expectedGeneration,
      expectedFingerprint: selection.expectedFingerprint,
    });
    if (result.ok) {
      setOperation('idle');
      setAnnouncement(copy.success);
    } else {
      setOperation('failed');
      setAnnouncement(copy.failure);
    }
  };

  const card = (visit: Visit, flagged: boolean) => {
    const beneficiary = snapshot.beneficiaries.find((item) => item.id === visit.beneficiaryId);
    return <article className={`anm-card${flagged ? ' anm-card--flagged' : ''}`} key={visit.id}>
      <div className="anm-card-heading">
        <h3>{beneficiary ? personName(beneficiary.name) : visit.beneficiaryId}</h3>
        <span className="anm-id">{visit.beneficiaryId}</span>
      </div>
      <p>{copy.husband}: {beneficiary ? personName(beneficiary.husbandName) : '—'}</p>
      <p>{copy.household}: {beneficiary?.householdLabel ?? '—'}</p>
      <p>{copy.stage}: ANC-{visit.ancStage}</p>
      <p>{copy.visitDate}: <time dateTime={visit.visitDate}>{formatDate(visit.visitDate)}</time></p>
      <p>{copy.savedAt}: {savedTime(visit.savedAt)}</p>
      {visit.syncedAt && <p>{copy.syncedAt}: {savedTime(visit.syncedAt)}</p>}
      {visit.verificationStatus === 'verified' && visit.verifiedAt
        ? <p className="anm-verified-time">{copy.verifiedAt}: {savedTime(visit.verifiedAt)}</p>
        : <p className="anm-pending-label">{copy.pending}</p>}
      {visit.flags.length > 0 && <div className="anm-card-reasons">
        {visit.flags.map((flag) => <p key={flag.code}><strong>{flag.reason}</strong></p>)}
      </div>}
      <button type="button" className="button button--secondary" onClick={() => openVisit(visit)}>
        {copy.openReview}
      </button>
    </article>;
  };

  if (selectedVisit && selection) {
    const beneficiary = snapshot.beneficiaries.find((item) => item.id === selectedVisit.beneficiaryId);
    const alreadyVerified = selectedVisit.verificationStatus === 'verified';
    return <section className="review-screen anm-dashboard" aria-labelledby="anm-detail-title">
      <header className="anm-topbar"><strong>{copy.heading}</strong><button type="button" className="anm-return" onClick={onReturn}>{copy.returnToAsha}</button></header>
      <button type="button" className="back-button" onClick={() => { setSelection(null); setOperation('idle'); }}>{copy.backToList}</button>
      <h1 id="anm-detail-title" tabIndex={-1}>{copy.detailTitle}</h1>
      {beneficiary && <section className="anm-identity" aria-label={copy.identityLabel}>
        <h2>{personName(beneficiary.name)}</h2>
        <p>{copy.husband}: {personName(beneficiary.husbandName)}</p>
        <p>{copy.household}: {beneficiary.householdLabel}</p>
        <p>{copy.stage}: ANC-{selectedVisit.ancStage}</p>
        <p>{copy.visitId}: <code>{selectedVisit.id}</code></p>
        <p>{copy.visitDate}: <time dateTime={selectedVisit.visitDate}>{formatDate(selectedVisit.visitDate)}</time></p>
        <p>{copy.revision}: {selectedVisit.revision}</p>
        <p>{copy.savedAt}: {savedTime(selectedVisit.savedAt)}</p>
        {selectedVisit.syncedAt && <p>{copy.syncedAt}: {savedTime(selectedVisit.syncedAt)}</p>}
      </section>}
      <VisitFieldCards visit={selectedVisit} notesAcknowledged />
      {selectedVisit.flags.length > 0 && <section className="anm-reasons" aria-labelledby="anm-reasons-title">
        <h2 id="anm-reasons-title">{copy.reasons}</h2>
        <p className="anm-flag-label">{copy.flagLabel}</p>
        {selectedVisit.flags.map((flag) => <article key={flag.code} className="anm-reason">
          <strong>{flag.reason}</strong><p>{flag.code}</p>
          {flag.evidence.length > 0 && <ul>{flag.evidence.map((line, index) => <li key={`${flag.code}-${index}`}>{line}</li>)}</ul>}
        </article>)}
      </section>}
      <details className="anm-evidence">
        <summary>{copy.evidence}</summary>
        {(['bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven'] as const).map((field) => {
          const value = selectedVisit[field];
          return <section key={field}>
            <h3>{captureCopy.labels[field]}</h3>
            <p>{copy.source}: {value.source ? copy.sourceNames[value.source] : '—'}</p>
            <p>{copy.confirmedAt}: {savedTime(value.confirmedAt)}</p>
            {value.evidence.length > 0 && <ul>{value.evidence.map((line, index) => <li key={`${field}-${index}`}>{line}</li>)}</ul>}
            {'findings' in value && value.findings && value.findings.length > 0 && <ul>
              {value.findings.map((finding, index) => <li key={`${field}-finding-${index}`}>
                {finding.concept}: {finding.status} · {finding.context} · {finding.evidence.join(' / ')}
              </li>)}
            </ul>}
          </section>;
        })}
        <h3>{copy.transcript}</h3><p>{selectedVisit.transcript || '—'}</p>
        <p>{copy.ruleVersion}: {selectedVisit.ruleVersion || '—'}</p>
      </details>
      <p className="anm-disclaimer">{copy.reviewDisclaimer}</p>
      {alreadyVerified && selectedVisit.verifiedAt && <p className="anm-success">{copy.verified} · {savedTime(selectedVisit.verifiedAt)}</p>}
      <p className="anm-announcement" role="status" aria-live="polite">{announcement}</p>
      {!alreadyVerified && <div className="anm-verify-area">
        <button type="button" className="button button--primary" onClick={verify} disabled={operation === 'processing'}>
          {operation === 'processing' ? copy.verifying : operation === 'failed' ? copy.retryVerify : copy.verify}
        </button>
      </div>}
      {onReset && <button type="button" className="anm-reset-link" onClick={onReset}>{hi.reset}</button>}
    </section>;
  }

  return <section className="review-screen anm-dashboard" aria-labelledby="anm-list-title">
    <header className="anm-topbar"><strong>{copy.heading}</strong><button type="button" className="anm-return" onClick={onReturn}>{copy.returnToAsha}</button></header>
    <h1 id="anm-list-title" tabIndex={-1}>{copy.heading}</h1>
    <p className="anm-disclaimer">{copy.reviewDisclaimer}</p>
    {remoteVisits.length === 0 && <div className="anm-empty" role="status"><strong>{copy.emptyTitle}</strong><p>{copy.emptyDescription}</p></div>}
    <section className="anm-queue-section" aria-labelledby="anm-flagged-title">
      <h2 id="anm-flagged-title">{copy.flaggedPending} <span className="anm-count">{flaggedPending.length}</span></h2>
      {flaggedPending.length ? flaggedPending.map((visit) => card(visit, true)) : <p className="anm-section-empty">{copy.flaggedEmpty}</p>}
    </section>
    <section className="anm-queue-section" aria-labelledby="anm-other-title">
      <h2 id="anm-other-title">{copy.otherPending} <span className="anm-count">{otherPending.length}</span></h2>
      {otherPending.length ? otherPending.map((visit) => card(visit, false)) : <p className="anm-section-empty">{copy.otherEmpty}</p>}
    </section>
    <section className="anm-queue-section" aria-labelledby="anm-verified-title">
      <h2 id="anm-verified-title">{copy.verifiedHistory} <span className="anm-count">{verifiedVisits.length}</span></h2>
      {verifiedVisits.length ? verifiedVisits.map((visit) => card(visit, false)) : <p className="anm-section-empty">{copy.verifiedEmpty}</p>}
    </section>
    {remoteVisits.length > 0 && pending.length === 0 && verifiedVisits.length === 0
      && <p className="anm-empty-hint">{copy.noSynchronizedVisits}</p>}
    {onReset && <button type="button" className="anm-reset-link" onClick={onReset}>{hi.reset}</button>}
  </section>;
}
