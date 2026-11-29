import { useEffect, useState } from 'react';
import { PatientMemoryCard } from '../../components/PatientMemoryCard';
import { WireLogo } from '../../components/WireLogo';
import { WireframeAccent } from '../../components/WireframeAccent';
import { compareConfirmedVisits, selectPatientMemory } from '../../domain/patientMemory';
import type { CorrectionField, Visit } from '../../domain/types';
import { formatDate, hi } from '../../i18n';
import {
  captureCopy, findingContextLabels, findingLabel, medicineStatusLabels, symptomStatusLabels,
} from '../../i18n/capture';
import { anmCopy as copy } from '../../i18n/anm';
import { intlLocale, useLang } from '../../i18n/locale';
import { personName } from '../../i18n/names';
import { p0Copy } from '../../i18n/p0';
import {
  ALLOWLISTED_CORRECTION_FIELDS, anmCorrectionErrorText, formatCorrectionFieldValue, p1Copy,
} from '../../i18n/p1';
import { reviewFlagReasons } from '../../i18n/review';
import type { LocalVisitRepository, PersistedSnapshot } from '../../services/persistence/contracts';
import { getVerificationFingerprint } from '../../services/persistence/schema';
import {
  selectCorrectionRequests, selectRemoteVisits, selectRevisionHistory, selectRevisionLinks,
} from '../../services/persistence/selectors';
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

function newestVerifiedFirst(left: Visit, right: Visit): number {
  const dateOrder = (Date.parse(right.verifiedAt ?? right.savedAt!) || 0) - (Date.parse(left.verifiedAt ?? left.savedAt!) || 0);
  return dateOrder || right.id.localeCompare(left.id);
}

export function AnmDashboard({ repository, snapshot, onReturn, onReset }: AnmDashboardProps) {
  const lang = useLang();
  const [selection, setSelection] = useState<Selection | null>(null);
  const [operation, setOperation] = useState<'idle' | 'processing' | 'failed'>('idle');
  const [announcement, setAnnouncement] = useState('');
  const [requestOpen, setRequestOpen] = useState(false);
  const [selectedFields, setSelectedFields] = useState<CorrectionField[]>([]);
  const [reason, setReason] = useState('');
  const [requestError, setRequestError] = useState<string | null>(null);

  const generation = repository.getGeneration();
  const remoteVisits = selectRemoteVisits(snapshot);
  const correctionRequests = selectCorrectionRequests(snapshot);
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
      setRequestOpen(false);
      setSelectedFields([]);
      setReason('');
      setRequestError(null);
    }
  }, [repository, selection, generation]);

  const verifiedVisits = remoteVisits.filter((visit) => visit.verificationStatus === 'verified')
    .sort(newestVerifiedFirst);
  const pending = remoteVisits.filter((visit) => visit.syncStatus === 'synced' && visit.verificationStatus === 'pending');
  const flaggedPending = pending.filter((visit) => visit.flags.length > 0).sort(oldestFirst);
  const otherPending = pending.filter((visit) => visit.flags.length === 0).sort(oldestFirst);

  const resetForm = () => {
    setRequestOpen(false);
    setSelectedFields([]);
    setReason('');
    setRequestError(null);
  };

  const openVisit = (visit: Visit) => {
    setSelection({
      visitId: visit.id,
      revision: visit.revision,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(visit),
    });
    setOperation('idle');
    setAnnouncement('');
    resetForm();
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

  const toggleField = (field: CorrectionField) => {
    setRequestError(null);
    setSelectedFields((current) =>
      current.includes(field) ? current.filter((item) => item !== field) : [...current, field]);
  };

  const submitCorrectionRequest = () => {
    if (!selection || !selectedVisit || selectedVisit.verificationStatus === 'verified') return;
    if (selectedFields.length === 0) {
      setRequestError(p1Copy.anm.validationFieldsRequired);
      return;
    }
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setRequestError(p1Copy.anm.validationReasonRequired);
      return;
    }
    const result = repository.requestCorrection({
      visitId: selection.visitId,
      expectedRevision: selection.revision,
      expectedFingerprint: selection.expectedFingerprint,
      expectedGeneration: selection.expectedGeneration,
      requestId: `req:${selection.visitId}:r${selection.revision}`,
      fields: selectedFields,
      reason: trimmedReason,
    });
    if (result.ok) {
      resetForm();
      setAnnouncement(p1Copy.anm.requestSuccess);
    } else {
      setRequestError(anmCorrectionErrorText(result.code));
    }
  };

  const card = (visit: Visit, flagged: boolean) => {
    const beneficiary = snapshot.beneficiaries.find((item) => item.id === visit.beneficiaryId);
    const openReq = correctionRequests.find((req) => req.visitId === visit.id && req.status !== 'resolved_after_sync');
    return <article className={`anm-card${flagged ? ' anm-card--flagged' : ''}`} key={visit.id}>
      <div className="anm-card-heading">
        <h3>{beneficiary ? personName(beneficiary.name) : visit.beneficiaryId}</h3>
        <span className="anm-id">{visit.beneficiaryId}</span>
      </div>
      <p>{copy.husband}: {beneficiary ? personName(beneficiary.husbandName) : '—'}</p>
      <p>{copy.household}: {beneficiary?.householdLabel ?? '—'}</p>
      <p>{copy.stage}: ANC-{visit.ancStage}{visit.revision > 1 ? ` · r${visit.revision}` : ''}</p>
      <p>{copy.visitDate}: <time dateTime={visit.visitDate}>{formatDate(visit.visitDate)}</time></p>
      <p>{copy.savedAt}: {savedTime(visit.savedAt)}</p>
      {visit.syncedAt && <p>{copy.syncedAt}: {savedTime(visit.syncedAt)}</p>}
      {visit.verificationStatus === 'verified' && visit.verifiedAt
        ? <p className="anm-verified-time">{copy.verifiedAt}: {savedTime(visit.verifiedAt)}</p>
        : <p className="anm-pending-label">{copy.pending}</p>}
      {openReq && (
        <p className="anm-correction-badge">
          {p1Copy.anm.correctionPendingBadge}
          {openReq.status === 'resubmitted_locally' ? ` · ${p1Copy.anm.resubmittedBadge}` : ''}
        </p>
      )}
      {visit.flags.length > 0 && <div className="anm-card-reasons">
        {visit.flags.map((flag) => <p key={flag.code}><strong>{reviewFlagReasons[flag.code] ?? flag.reason}</strong></p>)}
      </div>}
      <button type="button" className="button button--secondary" onClick={() => openVisit(visit)}>
        {copy.openReview}
      </button>
    </article>;
  };

  if (selectedVisit && selection) {
    const beneficiary = snapshot.beneficiaries.find((item) => item.id === selectedVisit.beneficiaryId);
    const alreadyVerified = selectedVisit.verificationStatus === 'verified';
    const openRequest = correctionRequests.find(
      (req) => req.visitId === selectedVisit.id && req.status !== 'resolved_after_sync',
    );
    const memory = selectPatientMemory(selectedVisit.beneficiaryId, remoteVisits, selectedVisit.visitDate, {
      excludeVisitId: selectedVisit.id,
      beforeSavedAt: selectedVisit.savedAt,
      beforeCreatedAt: selectedVisit.createdAt,
    });
    const prevRemote = memory.latest
      ? remoteVisits.find((item) => item.id === memory.latest?.visitId && item.status === 'saved')
      : undefined;
    const comparison = prevRemote ? compareConfirmedVisits(prevRemote, selectedVisit) : null;
    // Only expose archived revisions strictly older than the synchronized remote revision.
    const priorArchived = selectedVisit.revision > 1
      ? selectRevisionHistory(snapshot, selectedVisit.id)
        .filter((archived) => archived.revision < selectedVisit.revision)
        .sort((a, b) => a.revision - b.revision)
      : [];
    const visibleLinks = selectedVisit.revision > 1
      ? selectRevisionLinks(snapshot, selectedVisit.id)
        .filter((link) => link.revision <= selectedVisit.revision)
        .sort((a, b) => a.revision - b.revision)
      : [];

    return <section className="review-screen anm-dashboard" aria-labelledby="anm-detail-title">
      <header className="anm-topbar"><strong>{copy.heading}</strong><button type="button" className="anm-return" onClick={onReturn}>{copy.returnToAsha}</button></header>
      <button type="button" className="back-button" onClick={() => { setSelection(null); setOperation('idle'); resetForm(); }}>{copy.backToList}</button>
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
      <details className="information-disclosure">
        <summary>{lang === 'hi' ? 'पिछली मुलाक़ातें देखें' : 'View previous visits'}</summary>
        <PatientMemoryCard memory={memory} comparison={comparison} emptyText={p0Copy.memory.noPriorSynced} />
      </details>
      <VisitFieldCards visit={selectedVisit} notesAcknowledged />
      {selectedVisit.flags.length > 0 && <section className="anm-reasons" aria-labelledby="anm-reasons-title">
        <h2 id="anm-reasons-title">{copy.reasons}</h2>
        <p className="anm-flag-label">{copy.flagLabel}</p>
        {selectedVisit.flags.map((flag) => <article key={flag.code} className="anm-reason">
          <strong>{reviewFlagReasons[flag.code] ?? flag.reason}</strong><p>{flag.code}</p>
          {flag.evidence.length > 0 && <ul>{flag.evidence.map((line, index) => <li key={`${flag.code}-${index}`}>{line}</li>)}</ul>}
        </article>)}
      </section>}
      {selectedVisit.revision > 1 && visibleLinks.length > 0 && (
        <details className="anm-revision-history information-disclosure" open={!alreadyVerified}>
          <summary><span>{p1Copy.anm.revisionHistoryTitle}</span> ({visibleLinks.length})</summary>
          {visibleLinks.map((link) => {
            const prevVisit = priorArchived.find((v) => v.revision === link.previousRevision);
            const nextVisit = link.revision === selectedVisit.revision
              ? selectedVisit
              : priorArchived.find((v) => v.revision === link.revision);
            const req = correctionRequests.find((r) => r.id === link.correctionRequestId);
            return <article className="anm-revision-card" key={`${link.visitId}:${link.revision}`}>
              <p className="anm-revision-heading">
                <strong>{p1Copy.anm.revisionTransition(link.previousRevision, link.revision)}</strong>
                <span> · {savedTime(link.revisedAt)}</span>
              </p>
              {req && <p className="anm-revision-reason">{p1Copy.anm.reason}: {req.reason}</p>}
              <ul className="anm-resolution-list">
                {link.resolutions.map((res) => (
                  <li key={`${link.revision}:${res.field}`}>
                    <p>
                      <strong>{captureCopy.labels[res.field]}</strong> · <span>{p1Copy.resolutionKinds[res.kind]}</span>
                    </p>
                    {prevVisit && nextVisit && (
                      <p className="anm-diff-line">
                        {p1Copy.anm.previousValue}: {formatCorrectionFieldValue(prevVisit, res.field)} → {p1Copy.anm.revisedValue}: {formatCorrectionFieldValue(nextVisit, res.field)}
                      </p>
                    )}
                    <p className="anm-resolution-explanation">{p1Copy.anm.explanation}: {res.explanation}</p>
                  </li>
                ))}
              </ul>
            </article>;
          })}
        </details>
      )}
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
              {value.findings.map((finding, index) => {
                const statusLabel = (field === 'symptoms' ? symptomStatusLabels : medicineStatusLabels)[finding.status];
                const contextLabel = findingContextLabels[finding.context];
                const detail = [statusLabel, contextLabel, finding.evidence.join(' / ')].filter(Boolean).join(' · ');
                return <li key={`${field}-finding-${index}`}>
                  {findingLabel(finding.concept)}: {detail}
                </li>;
              })}
            </ul>}
          </section>;
        })}
        <h3>{copy.transcript}</h3><p>{selectedVisit.transcript || '—'}</p>
        <p>{copy.ruleVersion}: {selectedVisit.ruleVersion || '—'}</p>
      </details>
      <p className="anm-disclaimer">{copy.reviewDisclaimer}</p>
      {alreadyVerified && selectedVisit.verifiedAt && (
        <>
          <p className="anm-success">{copy.verified} · {savedTime(selectedVisit.verifiedAt)}</p>
          <p className="anm-immutable-note">{p1Copy.anm.verifiedImmutableNotice}</p>
        </>
      )}
      {!alreadyVerified && openRequest && (
        <section className="anm-correction-status" aria-labelledby="anm-correction-status-title">
          <h2 id="anm-correction-status-title">{p1Copy.anm.activeCorrectionTitle}</h2>
          <p className="anm-correction-badge">
            {openRequest.status === 'resubmitted_locally' ? p1Copy.anm.statusResubmitted : p1Copy.anm.statusRequested}
          </p>
          {openRequest.status === 'requested' && (
            <p>{openRequest.deliveredToLocal ? p1Copy.anm.deliveredYes : p1Copy.anm.deliveredNo}</p>
          )}
          <p>{p1Copy.anm.requestedFields}: {openRequest.fields.map((field) => captureCopy.labels[field]).join(', ')}</p>
          <p>{p1Copy.anm.reason}: {openRequest.reason}</p>
          <p id="anm-verify-blocked-note" className="anm-blocked-note">{p1Copy.anm.verifyBlockedByCorrection}</p>
        </section>
      )}
      <p className="anm-announcement" role="status" aria-live="polite">{announcement}</p>
      {!alreadyVerified && <div className="anm-verify-area">
        <button
          type="button"
          className="button button--primary"
          onClick={verify}
          disabled={operation === 'processing' || Boolean(openRequest)}
          aria-describedby={openRequest ? 'anm-verify-blocked-note' : undefined}
        >
          {operation === 'processing' ? copy.verifying : operation === 'failed' ? copy.retryVerify : copy.verify}
        </button>
        {!openRequest && !requestOpen && (
          <button
            type="button"
            className="button button--secondary"
            onClick={() => { setRequestOpen(true); setRequestError(null); }}
          >
            {p1Copy.anm.requestCorrectionToggle}
          </button>
        )}
        {!openRequest && requestOpen && (
          <section className="anm-correction-form" aria-labelledby="anm-request-form-title">
            <h2 id="anm-request-form-title">{p1Copy.anm.requestFormTitle}</h2>
            <p className="anm-disclaimer">{p1Copy.anm.requestFormNote}</p>
            <fieldset className="anm-field-checklist">
              <legend>{p1Copy.anm.selectFieldsLabel}</legend>
              {ALLOWLISTED_CORRECTION_FIELDS.map((field) => (
                <label className="anm-check-item" key={field}>
                  <input
                    type="checkbox"
                    checked={selectedFields.includes(field)}
                    onChange={() => toggleField(field)}
                  />
                  <span>{captureCopy.labels[field]}</span>
                </label>
              ))}
            </fieldset>
            <div className="anm-reason-field">
              <label htmlFor="anm-correction-reason">{p1Copy.anm.reasonLabel}</label>
              <textarea
                id="anm-correction-reason"
                value={reason}
                placeholder={p1Copy.anm.reasonPlaceholder}
                onChange={(event) => { setReason(event.target.value); setRequestError(null); }}
              />
            </div>
            {requestError && <p className="anm-form-error" role="alert">{requestError}</p>}
            <div className="anm-form-actions">
              <button type="button" className="button button--primary" onClick={submitCorrectionRequest}>
                {p1Copy.anm.submitRequest}
              </button>
              <button type="button" className="button button--secondary" onClick={resetForm}>
                {p1Copy.anm.cancelRequest}
              </button>
            </div>
          </section>
        )}
      </div>}
      {onReset && <button type="button" className="anm-reset-link" onClick={onReset}>{hi.reset}</button>}
    </section>;
  }

  return <section className="review-screen anm-dashboard" aria-labelledby="anm-list-title">
    <header className="anm-topbar">
      <WireframeAccent variant="header-grid" />
      <span className="anm-topbar-brand">
        <span className="anm-topbar-logo" aria-hidden="true"><WireLogo size={28} /></span>
        <strong>{hi.anmRolePill}</strong>
      </span>
      <button type="button" className="anm-return" onClick={onReturn}>{copy.returnToAsha}</button>
    </header>
    <h1 id="anm-list-title" tabIndex={-1}>{copy.heading}</h1>
    <p className="anm-disclaimer">{copy.reviewDisclaimer}</p>
    {remoteVisits.length === 0 && (
      <div className="anm-empty" role="status">
        <div className="empty-state-wire" aria-hidden="true"><WireLogo size={54} /></div>
        <strong>{copy.emptyTitle}</strong>
        <p>{copy.emptyDescription}</p>
      </div>
    )}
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
