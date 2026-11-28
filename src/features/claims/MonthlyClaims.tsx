import { useState } from 'react';
import { dateInTimeZone, systemClock, type Clock } from '../../domain/clock';
import { selectMonthlyClaims } from '../../domain/claims';
import { isISODate } from '../../domain/date';
import { claimsText as t } from '../../i18n/claims';
import type { PersistedSnapshot } from '../../services/persistence/contracts';
import { selectClaimInputs } from '../../services/persistence/selectors';
import '../../styles/claims.css';

type Props = { snapshot: PersistedSnapshot | null; clock?: Clock };
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function MonthlyClaims({ snapshot, clock = systemClock }: Props) {
  const [month, setMonth] = useState(() => dateInTimeZone(clock()).slice(0, 7));
  const [warning, setWarning] = useState(false);
  const summary = selectMonthlyClaims(snapshot ? selectClaimInputs(snapshot) : [], month);
  const totals = summary.totals;
  const stages = [1, 2, 3, 4] as const;
  const displayed = [
    ['recorded', t.recorded, totals.recorded],
    ['localQueued', t.localQueued, totals.localQueued],
    ['syncedPending', t.syncedPending, totals.syncedPending],
    ['verified', t.verified, totals.verified],
  ] as const;

  return (
    <section className="claims-page" aria-labelledby="claims-title">
      <header className="claims-header">
        <h1 id="claims-title" tabIndex={-1}>{t.title}</h1>
        <label className="claims-month-label" htmlFor="claims-month">{t.month}</label>
        <input
          id="claims-month"
          type="month"
          value={month}
          aria-invalid={warning}
          aria-describedby={warning ? 'claims-month-warning' : undefined}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (!MONTH_RE.test(value) || !isISODate(`${value}-01`)) {
              setWarning(true);
              return;
            }
            setMonth(value);
            setWarning(false);
          }}
        />
        {warning && <p className="claims-warning" id="claims-month-warning" role="alert">{t.invalidMonth}</p>}
      </header>

      <section className="claims-summary" aria-label="मासिक दावा सारांश">
        {displayed.map(([key, label, value]) => (
          <div className="claims-total" key={key}>
            <span>{label}</span>
            <strong data-testid={`claim-total-${key}`}>{value}</strong>
          </div>
        ))}
        <div className="claims-ready">
          <span>{t.claimReady}</span>
          <strong data-testid="claim-total-claimReady">{totals.claimReady}</strong>
        </div>
        <div className="claims-amount">
          <span>{t.amount}</span>
          <strong data-testid="claim-total-amount">—</strong>
        </div>
      </section>

      <section className="claims-stages" aria-label="ANC चरण के अनुसार दावा">
        {stages.map((stage) => {
          const count = summary.byStage[stage];
          return (
            <article className="claims-stage" key={stage} data-testid={`claim-stage-${stage}`}>
              <h2>{t.stage(stage)}</h2>
              <dl>
                {displayed.map(([key, label]) => (
                  <div key={key}><dt>{label}</dt><dd>{count[key]}</dd></div>
                ))}
                <div className="stage-ready"><dt>{t.claimReady}</dt><dd>{count.claimReady}</dd></div>
                <div><dt>{t.amount}</dt><dd>—</dd></div>
              </dl>
            </article>
          );
        })}
      </section>

      {summary.excludedVisitIds.length > 0 && (
        <p className="claims-warning" role="status">
          {t.excluded}: {summary.excludedVisitIds.join(', ')}.
        </p>
      )}
      <p className="claims-note">{t.limitation}</p>
    </section>
  );
}
