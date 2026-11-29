import type { Beneficiary, Visit } from '../domain/types';
import { formatDate, hi } from '../i18n';
import { intlLocale } from '../i18n/locale';
import { initial, personName } from '../i18n/names';
import { persistenceCopy } from '../i18n/persistence';
import { Icon } from './Icon';
import { StatusLabel } from './StatusLabel';

const shortDate = (dateOnly: string) => new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
  .format(new Date(`${dateOnly}T00:00:00+05:30`));

export function BeneficiaryCard({ beneficiary, completed = false, verified = false, syncStatus, onSelect }: {
  beneficiary: Beneficiary;
  completed?: boolean;
  verified?: boolean;
  syncStatus?: Visit['syncStatus'];
  onSelect: (id: string) => void;
}) {
  const showSyncStatus = completed && !verified && syncStatus !== undefined && syncStatus !== 'not_queued';
  const syncLabel = syncStatus === 'synced'
    ? persistenceCopy.synced
    : syncStatus === 'failed'
      ? persistenceCopy.syncFailed
      : persistenceCopy.queued;
  return <button type="button" className={`beneficiary-card${completed ? ' is-done' : ''}`} data-beneficiary-id={beneficiary.id} onClick={() => onSelect(beneficiary.id)}>
    <span className="bc-avatar" aria-hidden="true">{completed ? <Icon name="check" size={20} /> : initial(beneficiary.name)}</span>
    <span className="bc-main">
      <span className="bc-title">
        <span className="bc-name">{personName(beneficiary.name)}</span>
        <span className="anc-pill">ANC-{beneficiary.ancStage}</span>
      </span>
      <span className="bc-sub">
        <span className="household">{hi.house} {beneficiary.householdLabel}</span>
        <span aria-hidden="true"> · </span>
        <span>{hi.husband}: {personName(beneficiary.husbandName)}</span>
      </span>
      <span className="bc-meta">
        <span className="sr-only">{hi.anc} · {hi.due}: {formatDate(beneficiary.dueDate)}</span>
        <span aria-hidden="true">{shortDate(beneficiary.dueDate)}</span>
        <span aria-hidden="true"> · </span>
        <span className="patient-code">{beneficiary.id}</span>
      </span>
      {(completed || verified) && <span className="bc-status">
        {completed && <StatusLabel tone="teal">{persistenceCopy.dueComplete}</StatusLabel>}
        {showSyncStatus && <StatusLabel tone={syncStatus === 'synced' ? 'teal' : syncStatus === 'failed' ? 'coral' : 'amber'}>{syncLabel}</StatusLabel>}
        {verified && <StatusLabel>{hi.recordVerified}</StatusLabel>}
      </span>}
    </span>
    <span className="bc-end">
      <span className="sr-only">{completed ? persistenceCopy.newVisit : hi.select}</span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
    </span>
  </button>;
}
