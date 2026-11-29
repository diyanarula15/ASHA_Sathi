import React from 'react';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PatientHeader } from '../../components/PatientHeader';
import { PatientMemoryCard } from '../../components/PatientMemoryCard';
import { PrimaryButton } from '../../components/PrimaryButton';
import { ReviewFlag } from '../../components/ReviewFlag';
import { StatusLabel } from '../../components/StatusLabel';
import { compareConfirmedVisits, selectPatientMemory } from '../../domain/patientMemory';
import type { Visit } from '../../domain/types';
import { en, formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { historyCopy } from '../../i18n/history';
import { useLang } from '../../i18n/locale';
import { personName } from '../../i18n/names';
import { formatCorrectionFieldValue, p1Copy } from '../../i18n/p1';
import { formatSavedTime, persistenceCopy as copy } from '../../i18n/persistence';
import { reviewCopy } from '../../i18n/review';
import type { PersistedSnapshot } from '../../services/persistence/contracts';
import {
  selectCorrectionRequests, selectRevisionHistory, selectRevisionLinks,
} from '../../services/persistence/selectors';
import type { SyncState } from '../../services/sync';
import { VisitFieldCards } from './ClinicalFieldCards';
import { ShareSummaryAction } from './ShareSummaryAction';
import '../../styles/review.css';
import '../../styles/history.css';

export function VisitSyncStatus({ visit, sync, canSync, onRetry }: {
  visit: Visit;
  sync: SyncState;
  canSync: boolean;
  onRetry: () => void;
}) {
  const synced = visit.syncStatus === 'synced';
  const syncing = visit.syncStatus === 'syncing' && sync.running;
  const failed = visit.syncStatus === 'failed' || (visit.syncStatus === 'syncing' && !sync.running && sync.error !== null);
  const canRetry = failed || (visit.syncStatus === 'syncing' && !syncing)
    || (!synced && !sync.running && sync.error !== null);
  const syncLabel = synced ? copy.synced : syncing ? copy.syncing : failed ? copy.syncFailed : copy.queued;
  const reviewLabel = visit.verificationStatus === 'verified' ? copy.reviewVerified
    : visit.verificationStatus === 'pending' ? copy.reviewPending : copy.reviewNotSubmitted;
  return <>
    <div className="visit-statuses">
      <StatusLabel tone="teal"><Icon name="check" size={18} />{copy.savedLocally}</StatusLabel>
      <StatusLabel tone={synced ? 'teal' : 'amber'}>{syncing ? <Loader label={syncLabel} variant="wireframe" size={20} /> : <><Icon name={failed ? 'alert' : 'network'} size={18} />{syncLabel}</>}</StatusLabel>
      <StatusLabel><Icon name="people" size={18} />{reviewLabel}</StatusLabel>
    </div>
    {canRetry && <PrimaryButton variant="secondary" disabled={!canSync || sync.running} onClick={onRetry}>{copy.retrySync}</PrimaryButton>}
  </>;
}

type HistoryProps = {
  repositorySnapshot: PersistedSnapshot | null;
  detailId: string | null;
  onSelect: (id: string | null) => void;
  initialMonth?: string;
  sync: SyncState;
  canSync: boolean;
  onRetry: () => void;
};

export function VisitHistory({ repositorySnapshot, detailId, onSelect, initialMonth, sync, canSync, onRetry }: HistoryProps) {
  const lang = useLang();
  const statusProps = { sync, canSync, onRetry };
  const visits = repositorySnapshot?.savedVisits ?? [];
  const beneficiaries = repositorySnapshot?.beneficiaries ?? [];
  const correctionRequests = repositorySnapshot ? selectCorrectionRequests(repositorySnapshot) : [];
  // Undelivered remote requests remain hidden from ASHA until sync delivery.
  const deliveredOpenCorrection = (visitId: string) => correctionRequests.find(
    (req) => req.visitId === visitId && req.deliveredToLocal && req.status !== 'resolved_after_sync',
  );
  const selected = visits.find(({ id }) => id === detailId);
  const [statusFilter, setStatusFilter] = React.useState<HistoryStatus>('all');
  const normalizedInitial = initialMonth ?? '';
  const [monthState, setMonthState] = React.useState(() => ({ base: normalizedInitial, value: normalizedInitial }));
  const monthFilter = monthState.base === normalizedInitial ? monthState.value : normalizedInitial;
  const setMonthFilter = (value: string) => setMonthState({ base: normalizedInitial, value });
  const filteredVisits = visits.filter((visit) => matchesStatus(visit, statusFilter)
    && (!monthFilter || visit.visitDate.startsWith(monthFilter)));
  if (selected) {
    const beneficiary = beneficiaries.find(({ id }) => id === selected.beneficiaryId);
    const activeReq = deliveredOpenCorrection(selected.id);
    const priorHistory = repositorySnapshot
      ? [...selectRevisionHistory(repositorySnapshot, selected.id)].sort((a, b) => b.revision - a.revision)
      : [];
    const revisionLinks = repositorySnapshot
      ? selectRevisionLinks(repositorySnapshot, selected.id)
      : [];
    const memory = selectPatientMemory(selected.beneficiaryId, visits, selected.visitDate, {
      excludeVisitId: selected.id,
      beforeSavedAt: selected.savedAt,
      beforeCreatedAt: selected.createdAt,
    });
    const prevVisit = memory.latest
      ? visits.find((item) => item.id === memory.latest?.visitId && item.status === 'saved')
      : undefined;
    const comparison = prevVisit ? compareConfirmedVisits(prevVisit, selected) : null;
    return <section className="review-screen" aria-labelledby="history-detail-title">
      <button type="button" className="back-button" onClick={() => onSelect(null)}><Icon name="back" />{copy.backToVisits}</button>
      <h1 id="history-detail-title" tabIndex={-1}>{copy.details}</h1>
      {beneficiary && <PatientHeader beneficiary={beneficiary} />}
      <div className="review-identity">
        <p>{copy.visitDate} <time dateTime={selected.visitDate}>{formatDate(selected.visitDate)}</time></p>
        {selected.savedAt && <p>{copy.savedAt} <time dateTime={selected.savedAt}>{formatSavedTime(selected.savedAt)}</time></p>}
        {selected.verifiedAt && <p>{historyCopy.verifiedAt} <time dateTime={selected.verifiedAt}>{formatSavedTime(selected.verifiedAt)}</time></p>}
        <p className="small">
          {reviewCopy.visitId} <span className="patient-code">{selected.id}</span> ·{' '}
          {p1Copy.history.revisionLabel}: <span className="patient-code">{p1Copy.history.revisionShort(selected.revision)}</span>
        </p>
      </div>
      <VisitSyncStatus visit={selected} {...statusProps} />
      {activeReq && (
        <section className="history-correction-notice" aria-labelledby="history-correction-title">
          <h2 id="history-correction-title">{p1Copy.history.correctionPanelTitle}</h2>
          <StatusLabel tone={activeReq.status === 'resubmitted_locally' ? 'teal' : 'amber'}>
            <Icon name="alert" size={18} />
            {activeReq.status === 'resubmitted_locally'
              ? p1Copy.history.correctionResubmitted
              : p1Copy.history.correctionDelivered}
          </StatusLabel>
          <p className="small">{p1Copy.anm.requestedFields}: {activeReq.fields.map((field) => captureCopy.labels[field]).join(', ')}</p>
          <p className="small">{p1Copy.anm.reason}: {activeReq.reason}</p>
        </section>
      )}
      <details className="information-disclosure">
        <summary>{lang === 'hi' ? 'पिछली मुलाक़ातें देखें' : 'View previous visits'}</summary>
        <PatientMemoryCard memory={memory} comparison={comparison} />
      </details>
      <VisitFieldCards visit={selected} notesAcknowledged />
      {selected.flags.map((flag) => <ReviewFlag key={flag.code} flag={flag} />)}
      {selected.flags.length > 0 && <p className="small muted">{reviewCopy.flagNote}</p>}
      <ShareSummaryAction visit={selected} beneficiary={beneficiary} />
      {priorHistory.length > 0 && (
        <details className="history-revision-details">
          <summary>{p1Copy.history.priorRevisionsSummary(priorHistory.length)}</summary>
          <div className="history-revision-list">
            {priorHistory.map((archived) => {
              const link = revisionLinks.find((item) => item.previousRevision === archived.revision);
              const req = link ? correctionRequests.find((item) => item.id === link.correctionRequestId) : undefined;
              const nextRevVisit = link
                ? (link.revision === selected.revision
                  ? selected
                  : priorHistory.find((item) => item.revision === link.revision))
                : undefined;
              return (
                <article className="history-revision-card" key={`${archived.id}:${archived.revision}`}>
                  <p>
                    <strong>{p1Copy.history.revisionShort(archived.revision)}</strong>
                    {archived.savedAt && <> · <time dateTime={archived.savedAt}>{formatSavedTime(archived.savedAt)}</time></>}
                  </p>
                  {req && req.deliveredToLocal && <p className="small muted">{p1Copy.anm.reason}: {req.reason}</p>}
                  <dl className="history-revision-fields">
                    {(['bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven', 'notes'] as const).map((field) => (
                      <div key={field}>
                        <dt>{captureCopy.labels[field]}</dt>
                        <dd>{formatCorrectionFieldValue(archived, field)}</dd>
                      </div>
                    ))}
                  </dl>
                  {link && (
                    <ul className="history-resolution-list">
                      {link.resolutions.map((res) => (
                        <li key={`${link.revision}:${res.field}`}>
                          <strong>{captureCopy.labels[res.field]}</strong> · {p1Copy.resolutionKinds[res.kind]}
                          {nextRevVisit && ` (${formatCorrectionFieldValue(archived, res.field)} → ${formatCorrectionFieldValue(nextRevVisit, res.field)})`}
                          : {res.explanation}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              );
            })}
          </div>
        </details>
      )}
    </section>;
  }
  return <>
    <h1 tabIndex={-1}>{hi.visits}</h1>
    <p className="english" lang="en">{en.visits}</p>
    <details className="information-disclosure">
      <summary>{lang === 'hi' ? 'छँटाई' : 'Filters'}: {historyCopy.statusOptions.find(({ value }) => value === statusFilter)?.label}{monthFilter ? ` · ${monthFilter}` : ''}</summary>
    <div className="history-filters">
      <label>{historyCopy.statusLabel}
        <select aria-label={historyCopy.statusLabel} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as HistoryStatus)}>
          {historyCopy.statusOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label>{historyCopy.monthLabel}
        <input aria-label={historyCopy.monthLabel} type="month" value={monthFilter} onChange={(event) => setMonthFilter(event.target.value)} />
      </label>
    </div>
    </details>
    {visits.length === 0
      ? <EmptyState title={hi.visitsEmpty} description={hi.visitsHelp} icon="visits" />
      : filteredVisits.length === 0
        ? <EmptyState title={historyCopy.noMatches} description={historyCopy.noMatchesHelp} icon="visits" />
        : <div className="visit-history-list">
        {[...filteredVisits]
          .sort((a, b) => (Date.parse(b.savedAt ?? b.createdAt) || 0) - (Date.parse(a.savedAt ?? a.createdAt) || 0) || b.id.localeCompare(a.id))
          .map((visit) => {
          const beneficiary = beneficiaries.find(({ id }) => id === visit.beneficiaryId);
          const activeReq = deliveredOpenCorrection(visit.id);
          return <article className="review-identity visit-history-card" key={visit.id}>
            <h2>{beneficiary ? personName(beneficiary.name) : visit.beneficiaryId}</h2>
            {beneficiary && <p className="icon-row"><Icon name="home" size={20} />{hi.house} {beneficiary.householdLabel}</p>}
            <p className="small">ANC-{visit.ancStage} · {p1Copy.history.revisionShort(visit.revision)} · <time dateTime={visit.visitDate}>{formatDate(visit.visitDate)}</time></p>
            <VisitSyncStatus visit={visit} {...statusProps} />
            {activeReq && (
              <StatusLabel tone={activeReq.status === 'resubmitted_locally' ? 'teal' : 'amber'}>
                <Icon name="alert" size={18} />
                {activeReq.status === 'resubmitted_locally'
                  ? p1Copy.history.correctionResubmitted
                  : p1Copy.history.correctionDelivered}
              </StatusLabel>
            )}
            {visit.flags.map((flag) => <ReviewFlag key={flag.code} flag={flag} />)}
            <PrimaryButton variant="secondary" onClick={() => onSelect(visit.id)}>{copy.openDetails}</PrimaryButton>
          </article>;
        })}
      </div>}
  </>;
}

type HistoryStatus = 'all' | 'flagged' | 'pendingsync' | 'failed' | 'awaitingANM' | 'verified';
function matchesStatus(visit: Visit, status: HistoryStatus): boolean {
  switch (status) {
    case 'all': return true;
    case 'flagged': return visit.flags.length > 0;
    case 'pendingsync': return ['queued', 'syncing', 'failed'].includes(visit.syncStatus);
    case 'failed': return visit.syncStatus === 'failed';
    case 'awaitingANM': return visit.syncStatus === 'synced' && visit.verificationStatus === 'pending';
    case 'verified': return visit.syncStatus === 'synced' && visit.verificationStatus === 'verified';
  }
}
