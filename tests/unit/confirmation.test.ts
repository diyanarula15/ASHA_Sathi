import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview,
  applyParseResult,
  applyTargetedParseResult,
  beginParseRequest,
  beginTargetedParseRequest,
  beginConfirmation,
  getFieldsNeedingConfirmation,
  getNextRequiredField,
  getRecordFingerprint,
  getSaveEligibility,
  getUnresolvedRequiredFields,
  initializeEngine,
  interpretConfirmationResponse,
  isCurrentFieldConfirmed,
  isFinalReviewEligible,
  replaceFieldCandidate,
  respondToConfirmation,
  updateNotes,
  validateForFinalization,
  type EngineState,
  type FinalReviewInput,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER, type ParseResult, type RequiredField } from '../../src/domain/engineContracts';
import type { Field, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

function initial(patientId = 'P01', sessionId = `session-${patientId}`): EngineState {
  const beneficiary = createBeneficiaries(fixedClock).find(({ id }) => id === patientId)!;
  return initializeEngine(createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => `draft-${patientId}` }), sessionId);
}

function candidate<T>(value: T, evidence = 'Original user evidence'): Field<T> {
  return { value, source: 'typed', evidence: [evidence], state: 'needs_confirmation', version: 1, confirmedVersion: null, confirmedAt: null };
}

function populated(): EngineState {
  let state = initial();
  state = replaceFieldCandidate(state, 'bp', candidate({ systolic: 130, diastolic: 90 }, 'BP 130 by 90'));
  state = replaceFieldCandidate(state, 'monthsPregnant', candidate(7, 'saat mahine'));
  return replaceFieldCandidate(state, 'followUpDate', candidate('2026-12-04', 'ek hafte baad'));
}

function confirmedField(state: EngineState, field: RequiredField): EngineState {
  const prompted = beginConfirmation(state, field);
  expect(prompted.activePrompt).not.toBeNull();
  const result = respondToConfirmation(prompted, { ...prompted.activePrompt!, response: 'हाँ' }, fixedClock);
  expect(result.outcome).toBe('confirmed');
  return result.state;
}

function confirmed(state = populated()): EngineState {
  return REQUIRED_FIELD_ORDER.reduce((current, field) =>
    isCurrentFieldConfirmed(current, field) ? current : confirmedField(current, field), state);
}

const allAcknowledgments: FinalReviewInput = { identity: true, record: true, optional: true, notes: true };
function acknowledged(state = confirmed()): EngineState {
  return acknowledgeFinalReview(state, allAcknowledgments, fixedClock);
}

function codes(state: EngineState): string[] {
  return getSaveEligibility(state).reasons.map(({ code }) => code);
}

describe('confirmation response interpretation — I04', () => {
  it.each(['haan', 'हाँ', 'yes', 'जी हाँ', 'हाँ, सही है।'])('accepts an explicit current yes: %s', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('yes');
  });
  it.each(['nahin', 'नहीं', 'no', 'जी नहीं'])('recognizes explicit rejection: %s', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('no');
  });
  it.each(['haan nahi', 'हाँ नहीं', 'yes no'])('never resolves conflicting responses: %s', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('ambiguous');
  });
  it.each(['', '   ', 'BP 130 by 90', 'हाँ BP 130', 'शायद', 'yes maybe'])('does not promote silence/unrelated speech: %s', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('none');
  });
});

describe('immutable exact-value confirmation — I03/I04', () => {
  it('clones selected draft context, freezes all nested field objects and never shares caller references', () => {
    const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock });
    const state = initializeEngine(draft, 'test-session');
    draft.bp.evidence.push('outside mutation');
    expect(state.visit.bp.evidence).toEqual([]);
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.visit)).toBe(true);
    expect(Object.isFrozen(state.visit.bp)).toBe(true);
    expect(() => state.visit.bp.evidence.push('mutation')).toThrow(TypeError);
    const input = candidate({ systolic: 130, diastolic: 90 });
    const next = replaceFieldCandidate(state, 'bp', input);
    input.value!.systolic = 150;
    expect(next.visit.bp.value!.systolic).toBe(130);
    expect(() => { next.visit.bp.value!.systolic = 150; }).toThrow(TypeError);
  });

  it('requires a selected unsaved ANC draft and a non-empty session', () => {
    expect(() => initializeEngine({ ...initial().visit, status: 'saved' }, 's')).toThrow(TypeError);
    expect(() => initializeEngine(initial().visit, '')).toThrow(TypeError);
    expect(() => initializeEngine({ ...initial().visit, visitDate: '2026-02-31' }, 's')).toThrow(TypeError);
  });

  it('binds confirmation to patient, draft, session, prompt, exact version and evidence', () => {
    const prompted = beginConfirmation(populated(), 'bp');
    const prompt = prompted.activePrompt!;
    expect(prompt).toMatchObject({ draftId: 'draft-P01', beneficiaryId: 'P01', sessionId: 'session-P01', field: 'bp', version: 1 });
    const state = respondToConfirmation(prompted, { ...prompt, response: 'haan' }, fixedClock).state;
    expect(state.visit.bp).toMatchObject({ state: 'confirmed', confirmedVersion: state.visit.bp.version, confirmedAt: fixedClock().toISOString() });
    expect(state.confirmationReceipts.bp).toMatchObject(prompt);
    expect(isCurrentFieldConfirmed(state, 'bp')).toBe(true);
    expect(state.activePrompt).toBeNull();
  });

  it.each([
    { sessionId: 'old-session' }, { beneficiaryId: 'P05' }, { draftId: 'draft-P05' },
    { promptId: 'another-prompt' }, { version: 12 }, { valueKey: 'different-value' },
  ])('I04: ignores stale or cross-context yes without mutation: %j', (change) => {
    const state = beginConfirmation(populated(), 'bp');
    const result = respondToConfirmation(state, { ...state.activePrompt!, ...change, response: 'haan' }, fixedClock);
    expect(result).toMatchObject({ outcome: 'ignored' });
    expect(result.state).toBe(state);
    expect(result.state.visit.bp.confirmedVersion).toBeNull();
  });

  it('rejects old prompts after another prompt, correction, and patient/session change', () => {
    const first = beginConfirmation(populated(), 'bp');
    const old = first.activePrompt!;
    const second = beginConfirmation(first, 'bp');
    expect(second.activePrompt!.promptId).not.toBe(old.promptId);
    expect(respondToConfirmation(second, { ...old, response: 'haan' }, fixedClock).outcome).toBe('ignored');
    const edited = replaceFieldCandidate(first, 'bp', candidate({ systolic: 150, diastolic: 100 }));
    expect(respondToConfirmation(edited, { ...old, response: 'haan' }, fixedClock).outcome).toBe('ignored');
    const other = beginConfirmation(replaceFieldCandidate(initial('P05'), 'bp', candidate({ systolic: 130, diastolic: 90 })), 'bp');
    expect(respondToConfirmation(other, { ...old, response: 'haan' }, fixedClock).outcome).toBe('ignored');
  });

  it('I03: editing BP resets only its version/receipt, preserving unrelated confirmed months/date', () => {
    const state = acknowledged();
    const next = replaceFieldCandidate(state, 'bp', candidate({ systolic: 150, diastolic: 100 }));
    expect(next.visit.bp).toMatchObject({ state: 'needs_confirmation', version: 2, confirmedVersion: null, confirmedAt: null });
    expect(next.confirmationReceipts.bp).toBeUndefined();
    expect(next.visit.monthsPregnant).toEqual(state.visit.monthsPregnant);
    expect(next.visit.followUpDate).toEqual(state.visit.followUpDate);
    expect(isCurrentFieldConfirmed(next, 'monthsPregnant')).toBe(true);
    expect(next.acknowledgement).toBeNull();
    expect(getSaveEligibility(next).eligible).toBe(false);
  });

  it('no rejects the exact value, resets its confirmation, and never advances implicitly', () => {
    const state = beginConfirmation(confirmedField(populated(), 'bp'), 'bp');
    const result = respondToConfirmation(state, { ...state.activePrompt!, response: 'नहीं' }, fixedClock);
    expect(result.outcome).toBe('rejected');
    expect(result.state.visit.bp.state).toBe('needs_confirmation');
    expect(result.state.visit.bp.version).toBe(2);
    expect(result.state.visit.bp.confirmedAt).toBeNull();
    expect(result.state.confirmationReceipts.bp).toBeUndefined();
    expect(result.state.activePrompt).toBeNull();
  });

  it.each(['haan nahi', '', 'BP 150'])('does not change state after unaccepted response %s', (response) => {
    const state = beginConfirmation(populated(), 'bp');
    const result = respondToConfirmation(state, { ...state.activePrompt!, response }, fixedClock);
    expect(result.outcome).toBe('ignored');
    expect(result.state).toBe(state);
  });

  it('rejects a changed value/evidence even when a mutable clone preserves the version', () => {
    const state = beginConfirmation(populated(), 'bp');
    const valueChanged: EngineState = { ...state, visit: { ...state.visit, bp: { ...state.visit.bp, value: { systolic: 150, diastolic: 100 } } } };
    expect(respondToConfirmation(valueChanged, { ...state.activePrompt!, response: 'haan' }, fixedClock).outcome).toBe('ignored');
    const evidenceChanged: EngineState = { ...state, visit: { ...state.visit, bp: { ...state.visit.bp, evidence: ['different original words'] } } };
    expect(respondToConfirmation(evidenceChanged, { ...state.activePrompt!, response: 'haan' }, fixedClock).outcome).toBe('ignored');
  });

  it('rejects invalid confirmation times and handles equivalent UTC precision correctly', () => {
    const state = beginConfirmation(populated(), 'bp');
    expect(respondToConfirmation(state, { ...state.activePrompt!, response: 'haan' }, () => new Date('invalid')).outcome).toBe('ignored');
    expect(respondToConfirmation(state, { ...state.activePrompt!, response: 'haan' }, () => new Date('2026-11-26T00:00:00Z')).outcome).toBe('ignored');
    const sameInstant: EngineState = { ...state, visit: { ...state.visit, createdAt: '2026-11-27T04:30:00Z' } };
    expect(respondToConfirmation(sameInstant, { ...state.activePrompt!, response: 'haan' }, fixedClock).outcome).toBe('confirmed');
  });

  it('prioritizes present candidates before missing/invalid required fields', () => {
    let state = replaceFieldCandidate(initial(), 'monthsPregnant', candidate(7));
    state = replaceFieldCandidate(state, 'followUpDate', candidate('2026-12-04'));
    expect(getFieldsNeedingConfirmation(state)).toEqual(['monthsPregnant', 'followUpDate']);
    expect(getUnresolvedRequiredFields(state)).toEqual(['bp']);
    expect(getNextRequiredField(state)).toEqual({ field: 'monthsPregnant', action: 'confirm' });
    state = confirmedField(state, 'monthsPregnant');
    state = confirmedField(state, 'followUpDate');
    expect(getNextRequiredField(state)).toEqual({ field: 'bp', action: 'correct' });
    expect(isFinalReviewEligible(state)).toBe(false);
    expect(getNextRequiredField(confirmed())).toBeNull();
    expect(isFinalReviewEligible(confirmed())).toBe(true);
  });
});

describe('parser application and targeted corrections', () => {
  it('applies only clinical candidates and preserves unknown text rather than runtime identity overrides', () => {
    const begun = beginParseRequest(populated());
    const state = begun.state;
    const parsed = {
      origin: begun.origin,
      fields: {
        bp: candidate({ systolic: 120, diastolic: 80 }), monthsPregnant: candidate(7), followUpDate: candidate('2026-12-04'),
        symptoms: state.visit.symptoms, medicinesGiven: state.visit.medicinesGiven,
      },
      transcript: 'Sunita P05 ANC-4, BP 120 by 80, unknown 42', source: 'typed',
      notes: 'Sunita P05 ANC-4, unknown 42', evidenceSpans: [], ambiguities: [],
      beneficiaryId: 'P05', id: 'another-id', ancStage: 4, status: 'saved',
    } as ParseResult;
    const next = applyParseResult(state, parsed);
    expect(next.visit).toMatchObject({ beneficiaryId: 'P01', id: 'draft-P01', ancStage: 3, status: 'working', notes: 'Sunita P05 ANC-4, unknown 42' });
    expect(next.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(next.visit.bp.state).toBe('needs_confirmation');
  });

  it('targeted answer changes only its field and retains unrelated confirmed facts plus original audit text', () => {
    const state = updateNotes(confirmed(), 'unknown extra 42', 'original transcript');
    const begun = beginTargetedParseRequest(state, 'bp');
    const next = applyTargetedParseResult(begun.state, {
      origin: begun.origin, field: 'bp', candidate: candidate({ systolic: 150, diastolic: 100 }), source: 'typed',
      transcript: '150 by 100, extra dosage 30', notes: 'extra dosage 30', evidenceSpans: [], ambiguities: [],
    });
    expect(next.visit.monthsPregnant).toEqual(state.visit.monthsPregnant);
    expect(next.visit.followUpDate).toEqual(state.visit.followUpDate);
    expect(next.visit.bp.state).toBe('needs_confirmation');
    expect(next.visit.notes).toBe('unknown extra 42\nextra dosage 30');
    expect(next.visit.transcript).toBe('original transcript\n150 by 100, extra dosage 30');
  });
});

describe('authoritative finalization eligibility — I09/I22', () => {
  it('reports structured reasons for missing and unconfirmed required values', () => {
    expect(codes(initial())).toContain('REQUIRED_FIELD_MISSING');
    expect(codes(populated())).toContain('REQUIRED_FIELD_UNCONFIRMED');
    expect(codes(populated())).toContain('FINAL_IDENTITY_ACK_REQUIRED');
    expect(validateForFinalization(populated()).ok).toBe(false);
    expect(validateForFinalization(acknowledgeFinalReview(populated(), allAcknowledgments, fixedClock)).ok).toBe(false);
  });

  it('never trusts manually forged confirmed field flags without exact domain receipts', () => {
    const base = populated();
    const forged: Visit = { ...base.visit };
    for (const field of REQUIRED_FIELD_ORDER) {
      Object.assign(forged, { [field]: { ...forged[field], state: 'confirmed', confirmedVersion: forged[field].version, confirmedAt: fixedClock().toISOString() } });
    }
    const state = acknowledgeFinalReview({ ...base, visit: forged }, allAcknowledgments, fixedClock);
    expect(codes(state)).toContain('CONFIRMATION_MISMATCH');
    expect(validateForFinalization(state).ok).toBe(false);
  });

  it('rejects invalid numbers and required ambiguity even if a caller labels them confirmed', () => {
    const base = acknowledged();
    const invalid: EngineState = { ...base, visit: { ...base.visit, bp: { ...base.visit.bp, value: { systolic: 13, diastolic: 90 } } } };
    expect(codes(invalid)).toContain('REQUIRED_FIELD_INVALID');
    const ambiguous: EngineState = { ...base, visit: { ...base.visit, bp: { ...base.visit.bp, state: 'ambiguous' } } };
    expect(codes(ambiguous)).toContain('REQUIRED_FIELD_AMBIGUOUS');
    expect(beginConfirmation(ambiguous, 'bp').activePrompt).toBeNull();
    expect(validateForFinalization(invalid).ok).toBe(false);
  });

  it('rechecks value/source/evidence snapshots after confirmation even without a version increment', () => {
    const state = acknowledged();
    for (const change of [
      { value: { systolic: 150, diastolic: 100 } }, { evidence: ['another reading'] }, { source: 'sample' as const },
    ]) {
      const changed: EngineState = { ...state, visit: { ...state.visit, bp: { ...state.visit.bp, ...change } } };
      expect(codes(changed)).toContain('CONFIRMATION_MISMATCH');
      expect(codes(changed)).toContain('FINAL_ACK_STALE');
    }
  });

  it('binds final acknowledgment to selected identity, stage, visit date, notes and transcript', () => {
    const state = acknowledged();
    for (const change of [
      { beneficiaryId: 'P05' }, { id: 'other' }, { ancStage: 4 as const }, { visitDate: '2026-11-28' },
      { notes: 'changed unknown numbers 25' }, { transcript: 'new utterance' },
    ]) {
      const changed = { ...state, visit: { ...state.visit, ...change } };
      expect(codes(changed)).toContain('FINAL_ACK_STALE');
      expect(validateForFinalization(changed).ok).toBe(false);
    }
    expect(codes({ ...state, sessionId: 'different-session' })).toContain('CONFIRMATION_MISMATCH');
  });

  it.each(['identity', 'record', 'optional', 'notes'] as const)('requires explicit final %s acknowledgment', (key) => {
    const state = acknowledgeFinalReview(confirmed(), { ...allAcknowledgments, [key]: false }, fixedClock);
    expect(getSaveEligibility(state).eligible).toBe(false);
    expect(validateForFinalization(state).ok).toBe(false);
  });

  it('rejects truthy runtime non-booleans as explicit acknowledgment (lead review regression)', () => {
    for (const value of ['yes', 1, {}, []]) {
      const input = { identity: value, record: value, optional: value, notes: value } as unknown as FinalReviewInput;
      const state = acknowledgeFinalReview(confirmed(), input, fixedClock);
      expect(codes(state)).toEqual(expect.arrayContaining(['FINAL_IDENTITY_ACK_REQUIRED', 'FINAL_RECORD_ACK_REQUIRED', 'OPTIONAL_ACK_REQUIRED', 'NOTES_ACK_REQUIRED']));
    }
  });

  it('I22: unknown optionals remain null; explicit absence remains [] and is acknowledged with evidence', () => {
    const unknown = acknowledged();
    expect(getSaveEligibility(unknown).eligible).toBe(true);
    expect(unknown.visit.symptoms).toMatchObject({ value: null, state: 'missing', confirmedAt: null });
    const absent = acknowledged(replaceFieldCandidate(confirmed(), 'symptoms', candidate<string[]>([], 'bleeding nahi hai')));
    expect(absent.visit.symptoms).toMatchObject({ value: [], state: 'confirmed', confirmedVersion: 1 });
    expect(getSaveEligibility(absent).eligible).toBe(true);
  });

  it('requires clarification of contradictory/mixed optional facts, not just final acknowledgment', () => {
    const state = replaceFieldCandidate(confirmed(), 'symptoms', { ...candidate(['headache'], 'bleeding nahi hai; sir dard hai'), state: 'ambiguous' });
    expect(isFinalReviewEligible(state)).toBe(false);
    const ack = acknowledgeFinalReview(state, allAcknowledgments, fixedClock);
    expect(codes(ack)).toContain('OPTIONAL_FIELD_UNRESOLVED');
    expect(validateForFinalization(ack).ok).toBe(false);
  });

  it('rejects non-null optional missing/arbitrary states and non-current confirmation versions (lead review regression)', () => {
    const state = acknowledged(replaceFieldCandidate(confirmed(), 'symptoms', candidate(['headache'])));
    for (const value of [
      { ...state.visit.symptoms, state: 'missing' as const },
      { ...state.visit.symptoms, state: 'invented' as Field<string[]>['state'] },
      { ...state.visit.symptoms, confirmedVersion: 999 },
    ]) {
      const visit = { ...state.visit, symptoms: value };
      const changed: EngineState = { ...state, visit, acknowledgement: { ...state.acknowledgement!, recordKey: getRecordFingerprint(visit) } };
      expect(getSaveEligibility(changed).eligible).toBe(false);
      expect(isFinalReviewEligible(changed)).toBe(false);
    }
  });

  it('rejects final acknowledgments before the latest field confirmation', () => {
    let state = beginConfirmation(populated(), 'bp');
    const laterClock = () => new Date('2026-11-27T04:31:00.000Z');
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'haan' }, laterClock).state;
    expect(() => acknowledgeFinalReview(state, allAcknowledgments, fixedClock)).toThrow(RangeError);
    const ready = acknowledgeFinalReview(confirmed(state), allAcknowledgments, laterClock);
    const backwards: EngineState = { ...ready, acknowledgement: { ...ready.acknowledgement!, acknowledgedAt: fixedClock().toISOString() } };
    expect(codes(backwards)).toContain('FINAL_ACK_STALE');
  });

  it('validates a frozen working candidate without completing or queueing a visit', () => {
    const state = acknowledged();
    const result = validateForFinalization(state);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected validated working data');
    expect(result.candidate.visit).toMatchObject({ status: 'working', savedAt: null, syncStatus: 'not_queued', verificationStatus: 'not_submitted' });
    expect(Object.isFrozen(result.candidate.visit.bp.value)).toBe(true);
    expect(result.candidate.visit).not.toBe(state.visit);
  });
});
