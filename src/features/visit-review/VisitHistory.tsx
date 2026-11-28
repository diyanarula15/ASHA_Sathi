import React from 'react';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PatientHeader } from '../../components/PatientHeader';
import { PrimaryButton } from '../../components/PrimaryButton';
import { ReviewFlag } from '../../components/ReviewFlag';
import { StatusLabel } from '../../components/StatusLabel';
import type { Visit } from '../../domain/types';
import { en, formatDate, hi } from '../../i18n';
import { historyCopy } from '../../i18n/history';
import { personName } from '../../i18n/names';
import { formatSavedTime, persistenceCopy as copy } from '../../i18n/persistence';
import { reviewCopy } from '../../i18n/review';
import type { PersistedSnapshot } from '../../services/persistence/contracts';
import type { SyncState } from '../../services/sync';
import { VisitFieldCards } from './ClinicalFieldCards';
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
      <StatusLabel tone={synced ? 'teal' : 'amber'}>{syncing ? <Loader label={syncLabel} /> : <><Icon name={failed ? 'alert' : 'network'} size={18} />{syncLabel}</>}</StatusLabel>
      <StatusLabel><Icon name="people" size={18} />{reviewLabel}</StatusLabel>
    </div>
    {canRetry && <PrimaryButton variant="secondary" disabled={!canSync || sync.running} onClick={onRetry}>{copy.retrySync}</PrimaryButton>}
  </>;
}

type HistoryProps = {
  repositorySnapshot: PersistedSnapshot | null;
  detailId: string | null;
  onSelect: (id: string | null) => void;
  sync: SyncState;
  canSync: boolean;
  onRetry: () => void;
};

export function VisitHistory({ repositorySnapshot, detailId, onSelect, sync, canSync, onRetry }: HistoryProps) {
  const statusProps = { sync, canSync, onRetry };
  const visits = repositorySnapshot?.savedVisits ?? [];
  const beneficiaries = repositorySnapshot?.beneficiaries ?? [];
  const selected = visits.find(({ id }) => id === detailId);
  const [statusFilter, setStatusFilter] = React.useState<HistoryStatus>('all');
  const [monthFilter, setMonthFilter] = React.useState('');
  const filteredVisits = visits.filter((visit) => matchesStatus(visit, statusFilter)
    && (!monthFilter || visit.visitDate.startsWith(monthFilter)));
  if (selected) {
    const beneficiary = beneficiaries.find(({ id }) => id === selected.beneficiaryId);
    return <section className="review-screen" aria-labelledby="history-detail-title">
      <button type="button" className="back-button" onClick={() => onSelect(null)}><Icon name="back" />{copy.backToVisits}</button>
      <h1 id="history-detail-title" tabIndex={-1}>{copy.details}</h1>
      {beneficiary && <PatientHeader beneficiary={beneficiary} />}
      <div className="review-identity">
        <p>{copy.visitDate} <time dateTime={selected.visitDate}>{formatDate(selected.visitDate)}</time></p>
        {selected.savedAt && <p>{copy.savedAt} <time dateTime={selected.savedAt}>{formatSavedTime(selected.savedAt)}</time></p>}
        {selected.verifiedAt && <p>{historyCopy.verifiedAt} <time dateTime={selected.verifiedAt}>{formatSavedTime(selected.verifiedAt)}</time></p>}
        <p className="small">{reviewCopy.visitId} <span className="patient-code">{selected.id}</span></p>
      </div>
      <VisitSyncStatus visit={selected} {...statusProps} />
      <VisitFieldCards visit={selected} notesAcknowledged />
      {selected.flags.map((flag) => <ReviewFlag key={flag.code} flag={flag} />)}
      {selected.flags.length > 0 && <p className="small muted">{reviewCopy.flagNote}</p>}
    </section>;
  }
  return <>
    <h1 tabIndex={-1}>{hi.visits}</h1>
    <p className="english" lang="en">{en.visits}</p>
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
    {visits.length === 0
      ? <EmptyState title={hi.visitsEmpty} description={hi.visitsHelp} icon="visits" />
      : filteredVisits.length === 0
        ? <EmptyState title={historyCopy.noMatches} description={historyCopy.noMatchesHelp} icon="visits" />
        : <div className="visit-history-list">
        {[...filteredVisits].reverse().map((visit) => {
          const beneficiary = beneficiaries.find(({ id }) => id === visit.beneficiaryId);
          return <article className="review-identity visit-history-card" key={visit.id}>
            <h2>{beneficiary ? personName(beneficiary.name) : visit.beneficiaryId}</h2>
            {beneficiary && <p className="icon-row"><Icon name="home" size={20} />{hi.house} {beneficiary.householdLabel}</p>}
            <p className="small">ANC-{visit.ancStage} · <time dateTime={visit.visitDate}>{formatDate(visit.visitDate)}</time></p>
            <VisitSyncStatus visit={visit} {...statusProps} />
            {visit.flags.map((flag) => <ReviewFlag key={flag.code} flag={flag} />)}
            <PrimaryButton variant="secondary" onClick={() => onSelect(visit.id)}>{copy.openDetails}</PrimaryButton>
          </article>;
        })}
      </div>}
  </>;
}

type HistoryStatus = 'all' | 'pendingsync' | 'failed' | 'awaitingANM' | 'verified';
function matchesStatus(visit: Visit, status: HistoryStatus): boolean {
  switch (status) {
    case 'all': return true;
    case 'pendingsync': return ['queued', 'syncing', 'failed'].includes(visit.syncStatus);
    case 'failed': return visit.syncStatus === 'failed';
    case 'awaitingANM': return visit.syncStatus === 'synced' && visit.verificationStatus === 'pending';
    case 'verified': return visit.syncStatus === 'synced' && visit.verificationStatus === 'verified';
  }
}
