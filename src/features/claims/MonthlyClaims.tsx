import { useState } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { StatusLabel } from '../../components/StatusLabel';
import { WireframeAccent } from '../../components/WireframeAccent';
import { dateInTimeZone, systemClock, type Clock } from '../../domain/clock';
import { selectClaimReadiness, type ClaimCategory, type ClaimReadinessReason } from '../../domain/claims';
import { isISODate } from '../../domain/date';
import type { AncStage, CorrectionRequest } from '../../domain/types';
import { formatDate, hi } from '../../i18n';
import { claimsText as t } from '../../i18n/claims';
import { useLang } from '../../i18n/locale';
import { personName } from '../../i18n/names';
import { p0Copy } from '../../i18n/p0';
import type { PersistedSnapshot } from '../../services/persistence/contracts';
import { selectClaimInputs, selectCorrectionRequests } from '../../services/persistence/selectors';
import type { SyncState } from '../../services/sync';
import '../../styles/claims.css';

type Props = {
  snapshot: PersistedSnapshot | null;
  clock?: Clock;
  correctionRequests?: readonly CorrectionRequest[];
  onOpenVisits?: (month: string) => void;
  month?: string;
  onMonthChange?: (month: string) => void;
  onOpenDetail?: (visitId: string) => void;
  canSync?: boolean;
  sync?: SyncState;
  onRetry?: () => void;
};

type StageFilter = 'all' | AncStage;
type StatusFilter = 'all' | ClaimCategory;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const REASON_TONE: Record<ClaimReadinessReason, 'neutral' | 'teal' | 'amber' | 'coral'> = {
  queued: 'amber',
  syncing: 'amber',
  sync_failed: 'coral',
  awaiting_anm: 'neutral',
  correction_requested: 'coral',
  correction_resubmission_pending_sync: 'amber',
  documentation_ready: 'teal',
};

export function MonthlyClaims({
  snapshot,
  clock = systemClock,
  correctionRequests,
  onOpenVisits,
  month: controlledMonth,
  onMonthChange,
  onOpenDetail,
  canSync = false,
  sync,
  onRetry,
}: Props) {
  const lang = useLang();
  const [localMonth, setLocalMonth] = useState(() => dateInTimeZone(clock()).slice(0, 7));
  const [warning, setWarning] = useState(false);
  const [stageFilter, setStageFilter] = useState<StageFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const activeMonth = controlledMonth ?? localMonth;

  const activeCorrections = correctionRequests ?? (snapshot ? selectCorrectionRequests(snapshot) : []);
  const readiness = selectClaimReadiness(
    snapshot ? selectClaimInputs(snapshot) : [],
    activeMonth,
    activeCorrections,
  );
  const totals = readiness.totals;
  const stages: readonly AncStage[] = [1, 2, 3, 4];
  const displayed = [
    ['recorded', t.recorded, totals.recorded],
    ['localQueued', t.localQueued, totals.localQueued],
    ['syncedPending', t.syncedPending, totals.syncedPending],
    ['verified', t.verified, totals.verified],
  ] as const;

  const stageOptions: readonly { value: StageFilter; label: string }[] = [
    { value: 'all', label: p0Copy.claims.allStages },
    ...stages.map((stage) => ({ value: stage, label: t.stage(stage) })),
  ];
  const statusOptions: readonly { value: StatusFilter; label: string }[] = [
    { value: 'all', label: p0Copy.claims.allStatuses },
    { value: 'localQueued', label: t.localQueued },
    { value: 'syncedPending', label: t.syncedPending },
    { value: 'verified', label: t.verified },
  ];

  const beneficiaryById = new Map((snapshot?.beneficiaries ?? []).map((item) => [item.id, item]));
  const filteredItems = readiness.items.filter(
    (item) => (stageFilter === 'all' || item.ancStage === stageFilter)
      && (statusFilter === 'all' || item.category === statusFilter),
  );

  return (
    <section className="claims-page" aria-labelledby="claims-title">
      <header className="claims-header">
        <WireframeAccent variant="geodesic-corner" />
        <h1 id="claims-title" tabIndex={-1}>{t.title}</h1>
        <div className="claims-month-row">
          <label className="claims-month-label" htmlFor="claims-month">{t.month}</label>
          <input
            id="claims-month"
            type="month"
            value={activeMonth}
            aria-invalid={warning}
            aria-describedby={warning ? 'claims-month-warning' : undefined}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (!MONTH_RE.test(value) || !isISODate(`${value}-01`)) {
                setWarning(true);
                return;
              }
              setLocalMonth(value);
              onMonthChange?.(value);
              setWarning(false);
            }}
          />
        </div>
        {warning && <p className="claims-warning" id="claims-month-warning" role="alert">{t.invalidMonth}</p>}
      </header>

      <section className="claims-summary" aria-label={t.summaryLabel}>
        <div className="claims-hero-stats">
          <div className="claims-ready">
            <strong data-testid="claim-total-claimReady">{totals.claimReady}</strong>
            <span>{t.claimReady}</span>
          </div>
          <div className="claims-total claims-total--hero">
            <strong data-testid="claim-total-recorded">{totals.recorded}</strong>
            <span>{t.recorded}</span>
          </div>
          <div className="claims-amount">
            <strong data-testid="claim-total-amount">—</strong>
            <span>{t.amount}</span>
          </div>
        </div>
        <div className="claims-sub-stats">
          {displayed.slice(1).map(([key, label, value]) => (
            <div className="claims-total" key={key}>
              <strong data-testid={`claim-total-${key}`}>{value}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="claims-stages" aria-label={t.stagesLabel}>
        {stages.map((stage) => {
          const count = readiness.byStage[stage];
          return (
            <article className="claims-stage" key={stage} data-testid={`claim-stage-${stage}`}>
              <details className="claims-stage-details">
                <summary className="claims-stage-summary">
                  <span className="claims-stage-name">{t.stage(stage)}</span>
                  <span className="claims-stage-glance">
                    <span>{count.recorded} {t.recorded}</span>
                    <span aria-hidden="true">·</span>
                    <span className={count.claimReady > 0 ? 'is-ready' : undefined}>{count.claimReady} {t.claimReady}</span>
                    <svg className="claims-stage-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                  </span>
                </summary>
                <dl>
                  {displayed.map(([key, label]) => (
                    <div key={key}><dt>{label}</dt><dd>{count[key]}</dd></div>
                  ))}
                  <div className="stage-ready"><dt>{t.claimReady}</dt><dd>{count.claimReady}</dd></div>
                  <div><dt>{t.amount}</dt><dd>—</dd></div>
                </dl>
              </details>
            </article>
          );
        })}
      </section>

      <section className="claims-records" aria-label={p0Copy.claims.recordsHeading}>
        <h2 className="claims-records-title">{p0Copy.claims.recordsHeading}</h2>
        <details className="information-disclosure claims-filters">
          <summary>
            {lang === 'hi' ? 'छँटाई' : 'Filters'}: {stageOptions.find((option) => option.value === stageFilter)?.label} · {statusOptions.find((option) => option.value === statusFilter)?.label}
          </summary>
        <div className="claims-filter-group">
          <span className="claims-filter-label">{p0Copy.claims.filterStage}</span>
          <div className="claims-filter-row" role="group" aria-label={p0Copy.claims.filterStage}>
            {stageOptions.map((option) => (
              <button
                key={String(option.value)}
                type="button"
                className="claims-chip"
                aria-pressed={stageFilter === option.value}
                onClick={() => setStageFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <div className="claims-filter-group">
          <span className="claims-filter-label">{p0Copy.claims.filterStatus}</span>
          <div className="claims-filter-row" role="group" aria-label={p0Copy.claims.filterStatus}>
            {statusOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className="claims-chip"
                aria-pressed={statusFilter === option.value}
                onClick={() => setStatusFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        </details>
        {filteredItems.length === 0 ? (
          <p className="claims-records-empty">{p0Copy.claims.emptyRecords}</p>
        ) : (
          <div className="claims-records-list">
            {filteredItems.map((item) => {
              const beneficiary = beneficiaryById.get(item.beneficiaryId);
              const showRetry = (item.reason === 'sync_failed' || item.syncStatus === 'failed') && onRetry;
              return (
                <article className="claims-record-card" key={item.visitId} data-visit-id={item.visitId}>
                  <div className="claims-record-head">
                    <h3>{beneficiary ? personName(beneficiary.name) : item.beneficiaryId}</h3>
                    {beneficiary && (
                      <p className="claims-record-sub">
                        {hi.husband}: {personName(beneficiary.husbandName)} · {hi.house} {beneficiary.householdLabel}
                      </p>
                    )}
                  </div>
                  <p className="claims-record-meta">
                    {t.stage(item.ancStage)} · <time dateTime={item.visitDate}>{formatDate(item.visitDate)}</time>
                  </p>
                  <StatusLabel tone={REASON_TONE[item.reason]}>{p0Copy.claims.reasons[item.reason]}</StatusLabel>
                  {(onOpenDetail || showRetry) && (
                    <div className="claims-record-actions">
                      {onOpenDetail && (
                        <PrimaryButton variant="secondary" onClick={() => onOpenDetail(item.visitId)}>
                          {p0Copy.claims.openRecord}
                        </PrimaryButton>
                      )}
                      {showRetry && (
                        <PrimaryButton variant="secondary" disabled={!canSync || sync?.running} onClick={onRetry}>
                          {p0Copy.claims.retrySync}
                        </PrimaryButton>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {readiness.excludedVisitIds.length > 0 && (
        <p className="claims-warning" role="status">
          {t.excluded}: {readiness.excludedVisitIds.join(', ')}.
        </p>
      )}
      {onOpenVisits && (
        <div className="button-stack">
          <PrimaryButton variant="secondary" onClick={() => onOpenVisits(activeMonth)}>
            {t.viewMonthVisits}
          </PrimaryButton>
        </div>
      )}
      <p className="claims-note">{t.limitation}</p>
    </section>
  );
}
