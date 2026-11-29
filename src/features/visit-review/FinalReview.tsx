import { useState } from 'react';
import { getRecordFingerprint, type FinalReviewInput, type SaveRejection, type SaveRejectionCode } from '../../domain/confirmation';
import { compareConfirmedVisits, selectPatientMemory } from '../../domain/patientMemory';
import type { CorrectionField, Visit } from '../../domain/types';
import { FieldCard } from '../../components/FieldCard';
import { Icon } from '../../components/Icon';
import { Loader } from '../../components/Loader';
import { PatientMemoryCard } from '../../components/PatientMemoryCard';
import { PrimaryButton } from '../../components/PrimaryButton';
import { ReviewFlag } from '../../components/ReviewFlag';
import { StatusLabel } from '../../components/StatusLabel';
import { formatDate, hi } from '../../i18n';
import { captureCopy } from '../../i18n/capture';
import { useLang } from '../../i18n/locale';
import { personName } from '../../i18n/names';
import { formatCorrectionFieldValue, p1Copy } from '../../i18n/p1';
import { persistenceCopy } from '../../i18n/persistence';
import { reviewCopy, saveReasonText } from '../../i18n/review';
import type { VisitController, VisitWorkflowSnapshot } from '../visit-workflow/contracts';
import { ClinicalFieldCards } from './ClinicalFieldCards';
import '../../styles/review.css';

type FinalReviewProps = {
  snapshot: VisitWorkflowSnapshot;
  controller: VisitController;
  durable?: boolean;
  savedVisits?: readonly Visit[];
  onClearFollowUpLink?: () => void;
};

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

function isFieldChanged(current: Visit, source: Visit, field: CorrectionField): boolean {
  if (field === 'notes') return current.notes.trim() !== source.notes.trim();
  const a = current[field].value;
  const b = source[field].value;
  if (field === 'bp' && a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    return a.systolic !== b.systolic || a.diastolic !== b.diastolic;
  }
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** Shows the final record; checkbox state is sent with the explicit final tap, and save rules stay in the domain. */
export function FinalReview({ snapshot, controller, durable = false, savedVisits, onClearFollowUpLink }: FinalReviewProps) {
  useLang();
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
  const [unchangedNotes, setUnchangedNotes] = useState<Partial<Record<CorrectionField, string>>>({});
  const [unchangedErrors, setUnchangedErrors] = useState<Partial<Record<CorrectionField, boolean>>>({});
  const [notesDraft, setNotesDraft] = useState<{ base: string; value: string } | null>(null);
  const ack: FinalReviewInput = tickState.fingerprint === currentFingerprint
    ? tickState.ack
    : { identity: false, record: false, optional: false, notes: false };
  const setAck = (update: (current: FinalReviewInput) => FinalReviewInput) => {
    setTickState({ fingerprint: currentFingerprint, ack: update(ack) });
  };
  const { context, engine, beneficiary, eligibility, error, phase, review, correctionMeta, staleFollowUpRecovery } = snapshot;
  if (!context || !engine || !beneficiary) return null;
  const memory = savedVisits
    ? selectPatientMemory(beneficiary.id, savedVisits, engine.visit.visitDate, {
      excludeVisitId: engine.visit.id,
      beforeCreatedAt: engine.visit.createdAt,
    })
    : null;
  const prevVisit = memory?.latest
    ? savedVisits?.find((item) => item.id === memory.latest?.visitId && item.status === 'saved')
    : undefined;
  const comparison = prevVisit ? compareConfirmedVisits(prevVisit, engine.visit) : null;
  const flags = review?.flags ?? [];
  const finalizing = phase === 'finalizing';
  const ackRows = ackItems();
  const allTicked = ackRows.every(({ key }) => ack[key]);
  const unresolvedCorrectionFields: CorrectionField[] = correctionMeta
    ? correctionMeta.request.fields.filter((field) => {
      const res = correctionMeta.resolutions[field];
      if (!res || !res.explanation.trim()) return true;
      return isFieldChanged(engine.visit, correctionMeta.sourceVisit, field) && res.kind !== 'edited';
    })
    : [];
  // Acknowledgement reasons come from the local checkboxes, so the list matches what the user sees now.
  const domainReasons = eligibility.reasons.filter((reason) => !ACK_CODES.has(reason.code));
  const uncheckedReasons: SaveRejection[] = ackRows
    .filter(({ key }) => !ack[key])
    .map(({ key }) => ({ code: ACK_REASON_CODE[key], message: '' }));
  const remaining = [...domainReasons, ...uncheckedReasons];
  const currentNotesDraft = notesDraft && notesDraft.base === engine.visit.notes ? notesDraft.value : engine.visit.notes;

  const finalize = async () => {
    if (!controller.acknowledge(ack, context)) return;
    const acknowledged = controller.getSnapshot().engine;
    if (acknowledged) setTickState({ fingerprint: getRecordFingerprint(acknowledged.visit), ack });
    await controller.finalize(context);
  };

  const handleConfirmUnchanged = (field: CorrectionField) => {
    const explanation = (unchangedNotes[field] ?? '').trim();
    if (!explanation) {
      setUnchangedErrors((curr) => ({ ...curr, [field]: true }));
      return;
    }
    if (controller.confirmCorrectionUnchanged(field, explanation, context)) {
      setUnchangedErrors((curr) => ({ ...curr, [field]: false }));
    }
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

      {correctionMeta && (
        <section className="review-correction-card" aria-labelledby="correction-review-title">
          <div className="review-correction-head">
            <h2 id="correction-review-title">{p1Copy.correctionReview.heading}</h2>
            <StatusLabel tone="amber">
              {p1Copy.correctionReview.revisionBadge(correctionMeta.sourceVisit.revision, engine.visit.revision)}
            </StatusLabel>
          </div>
          <p className="small muted">
            {p1Copy.correctionReview.encounterIdentity}:{' '}
            <time dateTime={correctionMeta.sourceVisit.visitDate}>{formatDate(correctionMeta.sourceVisit.visitDate)}</time>
            {' · '}ANC-{correctionMeta.sourceVisit.ancStage}
            {' · '}
            <span className="patient-code">{correctionMeta.sourceVisit.id}</span>
          </p>
          <p><strong>{p1Copy.correctionReview.anmReason}:</strong> {correctionMeta.request.reason}</p>
          <ul className="review-correction-list">
            {correctionMeta.request.fields.map((field) => {
              const changed = isFieldChanged(engine.visit, correctionMeta.sourceVisit, field);
              const resolution = correctionMeta.resolutions[field];
              const isResolved = Boolean(resolution && resolution.explanation.trim() && (!changed || resolution.kind === 'edited'));
              const inputId = `unchanged-explanation-${field}`;
              return (
                <li className="review-correction-item" key={field} data-correction-field={field}>
                  <div className="review-correction-item-head">
                    <strong>{captureCopy.labels[field]}</strong>
                    <StatusLabel tone={isResolved ? 'teal' : 'amber'}>
                      {isResolved && resolution
                        ? p1Copy.resolutionKinds[resolution.kind]
                        : p1Copy.correctionReview.unresolvedBadge}
                    </StatusLabel>
                  </div>
                  <p className="small">
                    {p1Copy.correctionReview.previousLabel}: {formatCorrectionFieldValue(correctionMeta.sourceVisit, field)}
                  </p>
                  <p className="small">
                    {p1Copy.correctionReview.currentLabel}: {formatCorrectionFieldValue(engine.visit, field)}
                  </p>
                  {isResolved && resolution && (
                    <p className="small muted">{p1Copy.anm.explanation}: {resolution.explanation}</p>
                  )}
                  {!isResolved && (
                    <>
                      {field === 'notes' && (
                        <div className="review-notes">
                          <label htmlFor="correction-notes-edit">{p1Copy.correctionReview.editNotesLabel}</label>
                          <textarea
                            id="correction-notes-edit"
                            value={currentNotesDraft}
                            onChange={(event) => setNotesDraft({ base: engine.visit.notes, value: event.target.value })}
                          />
                          <PrimaryButton
                            variant="secondary"
                            disabled={currentNotesDraft.trim() === engine.visit.notes.trim()}
                            onClick={() => { controller.editNotes(currentNotesDraft, context); }}
                          >
                            {p1Copy.correctionReview.saveNotesBtn}
                          </PrimaryButton>
                        </div>
                      )}
                      {!changed && (
                        <div className="review-unchanged-box">
                          <label htmlFor={inputId}>{p1Copy.correctionReview.unchangedExplanationLabel}</label>
                          <input
                            id={inputId}
                            type="text"
                            value={unchangedNotes[field] ?? ''}
                            placeholder={p1Copy.correctionReview.unchangedExplanationPlaceholder}
                            onChange={(event) => {
                              const val = event.target.value;
                              setUnchangedNotes((curr) => ({ ...curr, [field]: val }));
                              setUnchangedErrors((curr) => ({ ...curr, [field]: false }));
                            }}
                          />
                          {unchangedErrors[field] && (
                            <p className="capture-error" role="alert"><Icon name="alert" />{p1Copy.correctionReview.explanationRequired}</p>
                          )}
                          <PrimaryButton variant="secondary" onClick={() => handleConfirmUnchanged(field)}>
                            {p1Copy.correctionReview.confirmUnchangedBtn}
                          </PrimaryButton>
                        </div>
                      )}
                    </>
                  )}
                  {!isResolved && changed && (
                    <p className="small muted">{p1Copy.correctionReview.completeFieldConfirm}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {memory && memory.visitCount > 0 && <PatientMemoryCard memory={memory} comparison={comparison} />}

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

      {(remaining.length > 0 || unresolvedCorrectionFields.length > 0) && (
        <section className="review-blocked" id="final-blockers" role={error === 'FINALIZATION_BLOCKED' ? 'alert' : undefined} aria-labelledby="blocked-title">
          <p className="icon-row"><Icon name="alert" /><strong id="blocked-title">{reviewCopy.blockedHeading}</strong></p>
          <ul className="review-reason-list">
            {unresolvedCorrectionFields.map((field) => (
              <li key={`correction:${field}`}>
                {p1Copy.correctionReview.blockerPrefix} {captureCopy.labels[field]}
              </li>
            ))}
            {remaining.map((reason) => <ReasonItem key={`${reason.code}:${reason.field ?? ''}`} reason={reason} />)}
          </ul>
        </section>
      )}
      {staleFollowUpRecovery && (
        <section className="review-blocked" role="alert" aria-labelledby="followup-stale-title">
          <p className="icon-row"><Icon name="alert" /><strong id="followup-stale-title">{p1Copy.followUpRecovery.heading}</strong></p>
          <p>{p1Copy.followUpRecovery.body}</p>
          <PrimaryButton
            variant="secondary"
            onClick={() => { if (onClearFollowUpLink) onClearFollowUpLink(); else controller.clearFollowUpLink(context); }}
          >
            {p1Copy.followUpRecovery.clearCta}
          </PrimaryButton>
        </section>
      )}
      {error === 'REPOSITORY_FAILED' && !staleFollowUpRecovery && (
        <p className="capture-error" role="alert"><Icon name="alert" />{durable ? persistenceCopy.saveFailed : reviewCopy.repositoryFailed}</p>
      )}
      {finalizing && <p className="capture-processing" role="status"><Loader label={durable ? persistenceCopy.saving : reviewCopy.finalizing} /></p>}

      <div className="button-stack">
        <PrimaryButton
          disabled={finalizing || !allTicked || unresolvedCorrectionFields.length > 0 || eligibility.reasons.some((reason) => !RESOLVED_BY_ACK.has(reason.code))}
          aria-describedby={remaining.length > 0 || unresolvedCorrectionFields.length > 0 ? 'final-blockers' : undefined}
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
