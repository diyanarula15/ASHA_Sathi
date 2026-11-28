import { useState } from 'react';
import { getRecordFingerprint, type FinalReviewInput, type SaveRejection, type SaveRejectionCode } from '../../domain/confirmation';
import { FieldCard } from '../../components/FieldCard';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PrimaryButton } from '../../components/PrimaryButton';
import { ReviewFlag } from '../../components/ReviewFlag';
import { hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { personName } from '../../i18n/names';
import { persistenceCopy } from '../../i18n/persistence';
import { reviewCopy, saveReasonText } from '../../i18n/review';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { ClinicalFieldCards } from './ClinicalFieldCards';
import '../../styles/review.css';

type FinalReviewProps = { snapshot: VisitWorkflowSnapshot; controller: VisitController; durable?: boolean };

// Read at render time (called from the component), so the labels follow the interface language.
function ackItems(): ReadonlyArray<{ key: keyof FinalReviewInput; label: string }> {
  return [
    { key: 'identity', label: reviewCopy.acks.identity },
    { key: 'record', label: reviewCopy.acks.record },
    { key: 'optional', label: reviewCopy.acks.optional },
    { key: 'notes', label: reviewCopy.acks.notes },
  ];
}

const ACK_REASON_CODE: Record<keyof FinalReviewInput, SaveRejectionCode> = {
  identity: 'FINAL_IDENTITY_ACK_REQUIRED',
  record: 'FINAL_RECORD_ACK_REQUIRED',
  optional: 'OPTIONAL_ACK_REQUIRED',
  notes: 'NOTES_ACK_REQUIRED',
};
const ACK_CODES = new Set<SaveRejectionCode>(Object.values(ACK_REASON_CODE));
// The explicit final acknowledgement itself resolves these, so they must not disable its button.
const RESOLVED_BY_ACK = new Set<SaveRejectionCode>([...ACK_CODES, 'OPTIONAL_FIELD_UNCONFIRMED', 'FINAL_ACK_STALE']);

/** Shows the final record; checkbox state is sent with the explicit final tap, and save rules stay in the domain. */
export function FinalReview({ snapshot, controller, durable = false }: FinalReviewProps) {
  // Ticks belong to the exact record they were given for; a changed record starts unticked.
  const currentFingerprint = snapshot.engine ? getRecordFingerprint(snapshot.engine.visit) : '';
  const [tickState, setTickState] = useState<{ fingerprint: string; ack: FinalReviewInput }>(() => {
    const saved = snapshot.engine?.acknowledgement;
    return {
      fingerprint: currentFingerprint,
      ack: {
        identity: saved?.identity ?? false,
        record: saved?.record ?? false,
        optional: saved?.optional ?? false,
        notes: saved?.notes ?? false,
      },
    };
  });
  const ack: FinalReviewInput = tickState.fingerprint === currentFingerprint
    ? tickState.ack
    : { identity: false, record: false, optional: false, notes: false };
  const setAck = (update: (current: FinalReviewInput) => FinalReviewInput) => {
    setTickState({ fingerprint: currentFingerprint, ack: update(ack) });
  };
  const { context, engine, beneficiary, eligibility, error, phase, review } = snapshot;
  if (!context || !engine || !beneficiary) return null;
  const flags = review?.flags ?? [];
  const finalizing = phase === 'finalizing';
  const ackRows = ackItems();
  const allTicked = ackRows.every(({ key }) => ack[key]);
  // Acknowledgement reasons come from the local checkboxes, so the list matches what the user sees now.
  const domainReasons = eligibility.reasons.filter((reason) => !ACK_CODES.has(reason.code));
  const uncheckedReasons: SaveRejection[] = ackRows
    .filter(({ key }) => !ack[key])
    .map(({ key }) => ({ code: ACK_REASON_CODE[key], message: '' }));
  const remaining = [...domainReasons, ...uncheckedReasons];
  const finalize = async () => {
    if (!controller.acknowledge(ack, context)) return;
    const acknowledged = controller.getSnapshot().engine;
    if (acknowledged) setTickState({ fingerprint: getRecordFingerprint(acknowledged.visit), ack });
    await controller.finalize(context);
  };

  return (
    <section className="review-screen final-review" aria-labelledby="final-title">
      <p className="eyebrow">{reviewCopy.finalStep}</p>
      <h1 id="final-title" tabIndex={-1}>{reviewCopy.finalHeading}</h1>
      <p className="english" lang="en">{reviewCopy.finalEnglish}</p>

      <section className="review-identity" aria-labelledby="identity-title">
        <h2 id="identity-title">{reviewCopy.identityHeading}</h2>
        <p><strong>{personName(beneficiary.name)}</strong></p>
        <p>{hi.husband}: {personName(beneficiary.husbandName)}</p>
        <p className="icon-row"><Icon name="home" size={20} /><span>{hi.house} {beneficiary.householdLabel}</span></p>
        <p className="small">{hi.anc} · ANC-{beneficiary.ancStage}</p>
      </section>

      <h2 className="review-section-title">{reviewCopy.requiredHeading}</h2>
      <ClinicalFieldCards engine={engine} showNotes={false} onEdit={(field) => { controller.editField(field, context); }} />

      <FieldCard
        label={captureCopy.labels.notes}
        englishLabel={captureCopy.englishLabels.notes}
        value={engine.visit.notes || null}
        state={engine.acknowledgement?.notes === true ? 'confirmed' : engine.visit.notes ? 'needs_confirmation' : 'missing'}
        evidence={engine.visit.transcript ? [engine.visit.transcript] : undefined}
      />

      {flags.length > 0 && (
        <section className="review-flags" aria-label={reviewCopy.flagNote}>
          {flags.map((flag) => <ReviewFlag key={flag.code} flag={flag} />)}
          <p className="small muted">{reviewCopy.flagNote}</p>
        </section>
      )}

      <fieldset className="review-acks">
        <legend>{reviewCopy.ackHeading}</legend>
        {ackRows.map(({ key, label }) => (
          <label className="review-check" key={key}>
            <input
              type="checkbox"
              checked={ack[key]}
              onChange={(event) => { const checked = event.target.checked; setAck((current) => ({ ...current, [key]: checked })); }}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>

      {remaining.length > 0 && (
        <section className="review-blocked" id="final-blockers" role={error === 'FINALIZATION_BLOCKED' ? 'alert' : undefined} aria-labelledby="blocked-title">
          <p className="icon-row"><Icon name="alert" /><strong id="blocked-title">{reviewCopy.blockedHeading}</strong></p>
          <ul className="review-reason-list">
            {remaining.map((reason) => <ReasonItem key={`${reason.code}:${reason.field ?? ''}`} reason={reason} />)}
          </ul>
        </section>
      )}
      {error === 'REPOSITORY_FAILED' && <p className="capture-error" role="alert"><Icon name="alert" />{durable ? persistenceCopy.saveFailed : reviewCopy.repositoryFailed}</p>}
      {finalizing && <p className="capture-processing" role="status"><Loader label={durable ? persistenceCopy.saving : reviewCopy.finalizing} /></p>}

      <div className="button-stack">
        <PrimaryButton
          disabled={finalizing || !allTicked || eligibility.reasons.some((reason) => !RESOLVED_BY_ACK.has(reason.code))}
          aria-describedby={remaining.length > 0 ? 'final-blockers' : undefined}
          onClick={() => { void finalize(); }}
        >
          {durable ? persistenceCopy.save : reviewCopy.finalize}
        </PrimaryButton>
      </div>
    </section>
  );
}

function ReasonItem({ reason }: { reason: SaveRejection }) {
  const text = saveReasonText(reason);
  return (
    <li>
      {text ?? <>{reviewCopy.genericReason} <small className="muted">{reason.code}</small></>}
    </li>
  );
}
