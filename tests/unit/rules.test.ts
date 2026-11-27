import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation,
  validateForFinalization, type FinalizationCandidate,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { DEMO_ANC_RULES, evaluateFinalReview, evaluateProvisionalReview } from '../../src/domain/rules';
import type { Field, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

function candidate<T>(value: T, evidence: string): Field<T> {
  return { value, state: 'needs_confirmation', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: null, confirmedAt: null };
}

function working(systolic = 130, diastolic = 90, symptoms: string[] | null = null): Visit {
  const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock, createId: () => 'rule-visit' });
  return {
    ...draft,
    bp: candidate({ systolic, diastolic }, `BP ${systolic} by ${diastolic}`),
    monthsPregnant: candidate(7, 'Saat mahine'),
    followUpDate: candidate('2026-12-04', 'ek hafte baad'),
    symptoms: symptoms === null ? draft.symptoms : candidate(symptoms, symptoms.length ? 'sir dard / bleeding / dhundhla' : 'sir dard nahi hai, bleeding nahi hai'),
  };
}

function finalCandidate(visit: Visit): FinalizationCandidate {
  let state = initializeEngine(visit, 'rules-session');
  for (const name of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, name);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error(`Expected test candidate: ${result.reasons.map(({ code }) => code).join(',')}`);
  return result.candidate;
}

const codes = (visit: Visit) => evaluateProvisionalReview(visit).flags.map(({ code }) => code);

describe('versioned demonstration rules (U01/U01b/U05/U10–U12/U27)', () => {
  it.each([
    [120, 80, []], [139, 89, []], [130, 90, ['BP_REVIEW']],
    [140, 89, ['BP_REVIEW']], [139, 90, ['BP_REVIEW']], [150, 100, ['BP_REVIEW']],
  ] as const)('uses the OR threshold for %s/%s', (systolic, diastolic, expected) => {
    expect(codes(working(systolic, diastolic))).toEqual(expected);
  });

  it('returns every matching reason with original BP and symptom evidence', () => {
    const visit = working(150, 100, ['headache', 'bleeding']);
    visit.symptoms.evidence = ['sir dard', 'bleeding hai'];
    const result = evaluateProvisionalReview(visit);
    expect(result).toMatchObject({ mode: 'provisional', ruleVersion: 'demo-anc-v1' });
    expect(result.flags.map(({ code }) => code)).toEqual(['BP_REVIEW', 'BLEEDING_REVIEW', 'BP_WITH_SYMPTOMS']);
    expect(result.flags[0]?.evidence).toEqual(['BP 150 by 100']);
    expect(result.flags[1]?.evidence).toEqual(['sir dard', 'bleeding hai']);
    expect(result.flags[2]?.evidence).toEqual(['BP 150 by 100', 'sir dard', 'bleeding hai']);
    expect(visit.flags).toEqual([]);
  });

  it('flags blurred vision and explicit bleeding without interpreting unknowns as absence', () => {
    expect(codes(working(130, 90, ['blurred_vision']))).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
    expect(codes(working(120, 80, ['bleeding']))).toEqual(['BLEEDING_REVIEW']);
    expect(codes(working(120, 80))).toEqual([]);
  });

  it('does not treat negated symptoms as positive or use residual notes as clinical facts', () => {
    const absent = working(150, 100, []);
    absent.notes = 'bleeding hai; sir dard; BP 250/150 (unresolved source text)';
    expect(codes(absent)).toEqual(['BP_REVIEW']);
    expect(codes(working(120, 80, []))).toEqual([]);
  });

  it.each(['ambiguous', 'invalid', 'missing'] as const)('ignores %s symptom candidates even when a positive value remains', (state) => {
    const visit = working(150, 100, ['bleeding', 'headache']);
    visit.symptoms.state = state;
    expect(codes(visit)).toEqual(['BP_REVIEW']);
  });

  it.each([[13, 90], [90, 130], [90, 90], [251, 90], [150.5, 100]] as const)('ignores invalid BP %s/%s even if marked a candidate', (systolic, diastolic) => {
    expect(codes(working(systolic, diastolic, ['headache']))).toEqual([]);
  });

  it('ignores ambiguous BP instead of selecting a retained reading', () => {
    const visit = working(150, 100, ['headache']);
    visit.bp.state = 'ambiguous';
    expect(codes(visit)).toEqual([]);
  });

  it('rejects sparse, empty and non-string evidence instead of producing unsupported provisional flags', () => {
    for (const evidence of [new Array<string>(1), [''], ['   '], [1] as unknown as string[], 'BP 150/100' as unknown as string[]]) {
      const visit = working(150, 100);
      visit.bp.evidence = evidence;
      expect(codes(visit)).toEqual([]);
    }
    const visit = working(120, 80, ['bleeding']);
    visit.symptoms.evidence = new Array<string>(1);
    expect(codes(visit)).toEqual([]);
  });

  it('supports explicit versioned configuration without mutating defaults', () => {
    const config = { version: 'demo-test-v2', systolicThreshold: 150, diastolicThreshold: 100 };
    expect(evaluateProvisionalReview(working(), config)).toMatchObject({ ruleVersion: 'demo-test-v2', flags: [] });
    expect(DEMO_ANC_RULES).toEqual({ version: 'demo-anc-v1', systolicThreshold: 140, diastolicThreshold: 90 });
    expect(Object.isFrozen(DEMO_ANC_RULES)).toBe(true);
    expect(() => evaluateProvisionalReview(working(), { ...config, diastolicThreshold: Number.NaN })).toThrow(RangeError);
  });

  it('distinguishes authoritative confirmed flags from provisional flags', () => {
    const final = finalCandidate(working(150, 100, ['headache']));
    const result = evaluateFinalReview(final);
    expect(result.mode).toBe('final');
    expect(result.flags.map(({ code }) => code)).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
    expect(Object.isFrozen(result.flags[0]?.evidence)).toBe(true);
  });

  it('rejects candidate state flags, stale confirmations and missing acknowledgment through the final API', () => {
    const final = finalCandidate(working());
    const changed = structuredClone(final);
    changed.visit.bp.value!.systolic = 150;
    expect(() => evaluateFinalReview(changed)).toThrow(TypeError);
    expect(() => evaluateFinalReview({ ...final, sessionId: 'another-session' })).toThrow(TypeError);
    expect(() => evaluateFinalReview({ ...final, acknowledgement: { ...final.acknowledgement, optional: false } })).toThrow(TypeError);
    const unconfirmed = { ...final, visit: working() };
    expect(() => evaluateFinalReview(unconfirmed)).toThrow(TypeError);
  });

  it('recomputes reasons from corrected facts and leaves inputs untouched', () => {
    const high = finalCandidate(working(150, 100, ['headache']));
    const normal = finalCandidate(working(120, 80, []));
    expect(evaluateFinalReview(high).flags).toHaveLength(2);
    expect(evaluateFinalReview(normal).flags).toEqual([]);
    expect(high.visit.flags).toEqual([]);
    expect(normal.visit.status).toBe('working');
  });
});
