import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import {
  beginConfirmation, beginParseRequest, beginTargetedParseRequest, cancelParseRequest,
  getSaveEligibility, initializeEngine, replaceFieldCandidate, respondToConfirmation, tryApplyParseResult,
  tryApplyTargetedParseResult, type EngineState, type ParseApplyOutcome,
} from '../../src/domain/confirmation';
import type { ClinicalField, ParseRejectionCode } from '../../src/domain/engineContracts';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import type { Field, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

const beneficiaries = createBeneficiaries(fixedClock);
const FULL_TEXT = 'BP 130/90; 7 mahine; follow-up 2026-12-04; IFA diya';

function draftFor(patientId: string, draftId = `draft-${patientId}`): Visit {
  const beneficiary = beneficiaries.find(({ id }) => id === patientId)!;
  return createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => draftId });
}

function engineFor(patientId: string, session = 'session-1', draftId?: string): EngineState {
  return initializeEngine(draftFor(patientId, draftId), session);
}

/** Begins a full request on the state and parses a result carrying that request's origin. */
function requestFull(state: EngineState, text = FULL_TEXT) {
  const begun = beginParseRequest(state);
  const result = parseVisit(text, { draft: state.visit, source: 'typed', origin: begun.origin });
  return { state: begun.state, result };
}

/** Begins a targeted request on the state and parses a correction carrying that request's origin. */
function requestTargeted<K extends ClinicalField>(state: EngineState, field: K, text: string) {
  const begun = beginTargetedParseRequest(state, field);
  const result = parseTargetedField(field, text, { draft: state.visit, source: 'typed', origin: begun.origin });
  return { state: begun.state, result };
}

function candidate<T>(value: T, evidence: string): Field<T> {
  return { value, source: 'typed', evidence: [evidence], state: 'needs_confirmation', version: 1, confirmedVersion: null, confirmedAt: null };
}

function confirm(state: EngineState, field: 'bp' | 'monthsPregnant' | 'followUpDate'): EngineState {
  const prompted = beginConfirmation(state, field);
  const response = respondToConfirmation(prompted, { ...prompted.activePrompt!, response: 'haan' }, fixedClock);
  expect(response.outcome).toBe('confirmed');
  return response.state;
}

/** A rejected result must hand back the identical input object and leave every field untouched. */
function expectRejected(input: EngineState, outcome: ParseApplyOutcome, before: EngineState, reason: ParseRejectionCode) {
  expect(outcome.outcome).toBe('rejected');
  expect(outcome.reason).toBe(reason);
  expect(outcome.state).toBe(input);
  expect(structuredClone(outcome.state)).toEqual(before);
}

describe('parse origin isolation: rejections leave every state field unchanged', () => {
  it('1: a P01 result cannot mutate a P05 draft', () => {
    const p01 = requestFull(engineFor('P01'));
    const p05 = requestFull(engineFor('P05')).state;
    const before = structuredClone(p05);
    expectRejected(p05, tryApplyParseResult(p05, p01.result), before, 'DRAFT_MISMATCH');
  });

  it('2: the first Sunita (P01) cannot mutate the second Sunita (P05)', () => {
    const sunitaP01 = requestFull(engineFor('P01'));
    const sunitaP05 = requestFull(engineFor('P05')).state;
    expect(sunitaP05.visit.bp.value).toBeNull();
    const before = structuredClone(sunitaP05);
    expectRejected(sunitaP05, tryApplyParseResult(sunitaP05, sunitaP01.result), before, 'DRAFT_MISMATCH');
  });

  it('2b: same draft ID across two beneficiaries is still rejected by beneficiary binding', () => {
    const origin = requestFull(engineFor('P01', 'session-1', 'shared-draft'));
    const other = requestFull(engineFor('P05', 'session-1', 'shared-draft')).state;
    const before = structuredClone(other);
    expectRejected(other, tryApplyParseResult(other, origin.result), before, 'BENEFICIARY_MISMATCH');
  });

  it('3: a result from draft 1 cannot mutate draft 2 for the same beneficiary', () => {
    const draft1 = requestFull(engineFor('P01', 'session-1', 'draft-1'));
    const draft2 = requestFull(engineFor('P01', 'session-1', 'draft-2')).state;
    const before = structuredClone(draft2);
    expectRejected(draft2, tryApplyParseResult(draft2, draft1.result), before, 'DRAFT_MISMATCH');
  });

  it('4: a new session on the same draft rejects results from the previous session', () => {
    const previous = requestFull(engineFor('P01', 'session-A'));
    const current = requestFull(initializeEngine(draftFor('P01'), 'session-B')).state;
    const before = structuredClone(current);
    expectRejected(current, tryApplyParseResult(current, previous.result), before, 'SESSION_MISMATCH');
  });

  it('5: a cancelled request rejects its late result', () => {
    const { state, result } = requestFull(engineFor('P01'));
    const cancelled = cancelParseRequest(state);
    expect(cancelled.activeParseRequest).toBeNull();
    const before = structuredClone(cancelled);
    expectRejected(cancelled, tryApplyParseResult(cancelled, result), before, 'NO_ACTIVE_REQUEST');
  });

  it('6: a targeted BP result for P01 cannot mutate a P05 draft', () => {
    const p01 = requestTargeted(engineFor('P01'), 'bp', '126 by 84');
    const p05 = requestTargeted(engineFor('P05'), 'bp', '140 by 90').state;
    const before = structuredClone(p05);
    expectRejected(p05, tryApplyTargetedParseResult(p05, p01.result), before, 'DRAFT_MISMATCH');
  });

  it('7: an old BP correction is rejected after the BP field version changes', () => {
    const requested = requestTargeted(engineFor('P01'), 'bp', '126 by 84');
    const edited = replaceFieldCandidate(requested.state, 'bp', candidate({ systolic: 150, diastolic: 100 }, '150 by 100'));
    expect(edited.visit.bp.version).toBe(requested.state.visit.bp.version + 1);
    const before = structuredClone(edited);
    expectRejected(edited, tryApplyTargetedParseResult(edited, requested.result), before, 'TARGET_VERSION_STALE');
  });

  it('8: a superseded full result is rejected while the newer request applies', () => {
    const first = requestFull(engineFor('P01'), 'BP 130/90; 7 mahine; follow-up 2026-12-04');
    const second = requestFull(first.state, 'BP 128/82; 7 mahine; follow-up 2026-12-04');
    const before = structuredClone(second.state);
    expectRejected(second.state, tryApplyParseResult(second.state, first.result), before, 'REQUEST_SUPERSEDED');
    const applied = tryApplyParseResult(second.state, second.result);
    expect(applied.outcome).toBe('applied');
    expect(applied.state.visit.bp.value).toEqual({ systolic: 128, diastolic: 82 });
  });

  it('9: a fresh draft and engine after reset rejects an old result', () => {
    const old = requestFull(engineFor('P01', 'session-old', 'draft-old'));
    const reset = requestFull(engineFor('P01', 'session-reset', 'draft-reset')).state;
    const before = structuredClone(reset);
    expectRejected(reset, tryApplyParseResult(reset, old.result), before, 'DRAFT_MISMATCH');
  });

});

describe('parse origin isolation: correctly bound results apply exactly once', () => {
  it('10: a correctly bound full result applies its values and consumes the request', () => {
    const { state, result } = requestFull(engineFor('P01'));
    const outcome = tryApplyParseResult(state, result);
    expect(outcome.outcome).toBe('applied');
    expect(outcome.reason).toBeUndefined();
    expect(outcome.state.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(outcome.state.visit.monthsPregnant.value).toBe(7);
    expect(outcome.state.visit.followUpDate.value).toBe('2026-12-04');
    expect(outcome.state.activeParseRequest).toBeNull();
    expect(outcome.state.requestSequence).toBe(1);
  });

  it('replaying an applied full result is rejected without mutation', () => {
    const { state, result } = requestFull(engineFor('P01'));
    const applied = tryApplyParseResult(state, result).state;
    const before = structuredClone(applied);
    expectRejected(applied, tryApplyParseResult(applied, result), before, 'NO_ACTIVE_REQUEST');
  });

  it('11: a correctly bound targeted BP correction keeps other confirmed facts intact', () => {
    const bound = requestFull(engineFor('P01'));
    const full = tryApplyParseResult(bound.state, bound.result);
    expect(full.outcome).toBe('applied');
    const withMonths = confirm(full.state, 'monthsPregnant');
    const monthsBefore = structuredClone(withMonths.visit.monthsPregnant);
    const receiptBefore = structuredClone(withMonths.confirmationReceipts.monthsPregnant);
    expect(monthsBefore.confirmedVersion).toBe(monthsBefore.version);
    expect(receiptBefore).toBeDefined();

    const correction = requestTargeted(withMonths, 'bp', '126 by 84');
    const outcome = tryApplyTargetedParseResult(correction.state, correction.result);
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.bp.value).toEqual({ systolic: 126, diastolic: 84 });
    expect(outcome.state.visit.bp.state).toBe('needs_confirmation');
    expect(outcome.state.visit.monthsPregnant).toEqual(monthsBefore);
    expect(outcome.state.confirmationReceipts.monthsPregnant).toEqual(receiptBefore);
    expect(outcome.state.activeParseRequest).toBeNull();
  });

  it('replaying an applied targeted correction is rejected without mutation', () => {
    const correction = requestTargeted(engineFor('P01'), 'bp', '126 by 84');
    const applied = tryApplyTargetedParseResult(correction.state, correction.result).state;
    const before = structuredClone(applied);
    expectRejected(applied, tryApplyTargetedParseResult(applied, correction.result), before, 'NO_ACTIVE_REQUEST');
  });
});

describe('parse origin isolation: origin capture and kind binding', () => {
  it('captures the origin as a frozen copy, so mutating the caller object later changes nothing', () => {
    const state = engineFor('P01');
    const begun = beginParseRequest(state);
    const mutable = { ...begun.origin };
    const result = parseVisit(FULL_TEXT, { draft: state.visit, source: 'typed', origin: mutable });
    mutable.requestId = 'forged:parse:99';
    mutable.draftId = 'draft-P05';
    expect(result.origin).toEqual(begun.origin);
    expect(Object.isFrozen(result.origin)).toBe(true);
    expect(tryApplyParseResult(begun.state, result).outcome).toBe('applied');
  });

  it('rejects a result with no origin (the parser never invents one)', () => {
    const state = requestFull(engineFor('P01')).state;
    const unbound = parseVisit(FULL_TEXT, { draft: state.visit, source: 'typed' });
    expect(unbound.origin).toBeUndefined();
    const before = structuredClone(state);
    expectRejected(state, tryApplyParseResult(state, unbound), before, 'ORIGIN_MISSING');
  });

  it('drops a targeted origin when the parsed field differs from the requested field', () => {
    const begun = beginTargetedParseRequest(engineFor('P01'), 'bp');
    const other = parseTargetedField('monthsPregnant', '7 mahine', { draft: begun.state.visit, source: 'typed', origin: begun.origin });
    expect(other.origin).toBeUndefined();
    const before = structuredClone(begun.state);
    expectRejected(begun.state, tryApplyTargetedParseResult(begun.state, other), before, 'ORIGIN_MISSING');
  });

  it('rejects a full result delivered while a targeted request is active', () => {
    const targeted = beginTargetedParseRequest(engineFor('P01'), 'bp');
    const forged = {
      ...parseVisit(FULL_TEXT, { draft: targeted.state.visit, source: 'typed' }),
      origin: { draftId: targeted.origin.draftId, beneficiaryId: targeted.origin.beneficiaryId, sessionId: targeted.origin.sessionId, requestId: targeted.origin.requestId },
    };
    const before = structuredClone(targeted.state);
    expectRejected(targeted.state, tryApplyParseResult(targeted.state, forged), before, 'REQUEST_KIND_MISMATCH');
  });

  it('rejects a targeted correction delivered while a full request is active', () => {
    const full = beginParseRequest(engineFor('P01'));
    const correction = parseTargetedField('bp', '126 by 84', { draft: full.state.visit, source: 'typed' });
    const forged = {
      ...correction,
      origin: { ...full.origin, field: 'bp' as const, fieldVersion: full.state.visit.bp.version },
    };
    const before = structuredClone(full.state);
    expectRejected(full.state, tryApplyTargetedParseResult(full.state, forged), before, 'REQUEST_KIND_MISMATCH');
  });
});

describe('targeted optional answers merge with earlier findings (S06)', () => {
  function withSymptoms(text: string): EngineState {
    const bound = requestFull(engineFor('P01'), text);
    const outcome = tryApplyParseResult(bound.state, bound.result);
    expect(outcome.outcome).toBe('applied');
    return outcome.state;
  }

  it('keeps earlier present concepts and adds the newly reported one', () => {
    const state = withSymptoms('BP 150/100, sir dard hai, soojan hai');
    expect(state.visit.symptoms.value).toEqual(['headache', 'swelling']);
    const answer = requestTargeted(state, 'symptoms', 'Bleeding hai');
    const outcome = tryApplyTargetedParseResult(answer.state, answer.result);
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.symptoms.value).toEqual(['headache', 'swelling', 'bleeding']);
    expect(outcome.state.visit.symptoms.state).toBe('needs_confirmation');
  });

  it('a contradicting targeted answer makes that concept ambiguous and the save gate blocks', () => {
    const state = withSymptoms('BP 150/100, sir dard hai, soojan hai');
    const answer = requestTargeted(state, 'symptoms', 'sir dard nahi hai');
    const outcome = tryApplyTargetedParseResult(answer.state, answer.result);
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.symptoms.state).toBe('ambiguous');
    expect(outcome.state.visit.symptoms.value).toEqual(['swelling']);
    const codes = getSaveEligibility(outcome.state).reasons.map(({ code }) => code);
    expect(codes).toContain('OPTIONAL_FIELD_UNRESOLVED');
  });

  it('a targeted answer for a required field still replaces the earlier value', () => {
    const state = withSymptoms('BP 150/100, sir dard hai, soojan hai');
    const answer = requestTargeted(state, 'bp', '126 by 84');
    const outcome = tryApplyTargetedParseResult(answer.state, answer.result);
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.bp.value).toEqual({ systolic: 126, diastolic: 84 });
  });
});
