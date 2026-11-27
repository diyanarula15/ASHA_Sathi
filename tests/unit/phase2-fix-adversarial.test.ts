import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import {
  acknowledgeFinalReview, applyParseResult, beginConfirmation, beginParseRequest, beginTargetedParseRequest,
  cancelParseRequest, getSaveEligibility, initializeEngine, replaceFieldCandidate, resolveOptionalFinding,
  respondToConfirmation, tryApplyParseResult, tryApplyTargetedParseResult, validateForFinalization,
  type EngineState, type FinalReviewInput, type OptionalFindingResolutionRequest,
} from '../../src/domain/confirmation';
import { REQUIRED_FIELD_ORDER, type RequiredField } from '../../src/domain/engineContracts';
import { processTargetedAnswer, processTranscript } from '../../src/domain/process';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import { evaluateProvisionalReview } from '../../src/domain/rules';
import type { Field, FindingContext, FindingStatus, ReportedFinding, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';

/*
 * Adversarial QA for the phase-2 corrections. Round 1 tests were named "DEFECT:" and encoded the
 * correct behaviour; once a defect was fixed the test was renamed "FIXED (Dn):" with its assertion
 * unchanged. Any still-open defect keeps the "DEFECT:" prefix and fails. "KNOWN LIMITATION" uses
 * it.fails. Severity and owner are in qa/phase-02-corrections/agent-d-review.md.
 */

const beneficiaries = createBeneficiaries(fixedClock);

function draftFor(patientId: string, draftId = `draft-${patientId}`): Visit {
  const beneficiary = beneficiaries.find(({ id }) => id === patientId)!;
  return createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => draftId });
}

function engineFor(patientId: string, session = `sess-${patientId}`, draftId?: string): EngineState {
  return initializeEngine(draftFor(patientId, draftId), session);
}

function parseFull(state: EngineState, text: string) {
  const begun = beginParseRequest(state);
  const result = parseVisit(text, { draft: state.visit, source: 'typed', origin: begun.origin });
  return { state: begun.state, result };
}

function applyText(text: string, base = engineFor('P01')): EngineState {
  const { state, result } = parseFull(base, text);
  const outcome = tryApplyParseResult(state, result);
  expect(outcome.outcome).toBe('applied');
  return outcome.state;
}

/** Parser output only (fields and findings), without any engine binding. */
function parseOnly(text: string) {
  return parseVisit(text, { draft: draftFor('P01'), source: 'typed' });
}

function statuses(field: { findings?: ReportedFinding[] }): Record<string, string> {
  return Object.fromEntries((field.findings ?? []).map(({ concept, status }) => [concept, status]));
}

function flagsOf(state: EngineState): string[] {
  return evaluateProvisionalReview(state.visit).flags.map(({ code }) => code);
}

function flagsForText(text: string): string[] {
  return flagsOf(applyText(text));
}

function saveCodes(state: EngineState): string[] {
  return getSaveEligibility(state).reasons.map(({ code }) => code);
}

function confirmRequired(state: EngineState): EngineState {
  return REQUIRED_FIELD_ORDER.reduce((current, field) => {
    const prompted = beginConfirmation(current, field);
    const response = respondToConfirmation(prompted, { ...prompted.activePrompt!, response: 'haan' }, fixedClock);
    expect(response.outcome).toBe('confirmed');
    return response.state;
  }, state);
}

const ACK_ALL: FinalReviewInput = { identity: true, record: true, optional: true, notes: true };

function acknowledged(state: EngineState): EngineState {
  return acknowledgeFinalReview(state, ACK_ALL, fixedClock);
}

function candidate<T>(value: T, evidence: string, state: Field<T>['state'] = 'needs_confirmation'): Field<T> {
  return { value, state, source: 'typed', evidence: [evidence], version: 1, confirmedVersion: null, confirmedAt: null };
}

function optionalField(
  findings: ReportedFinding[] | undefined,
  value: string[] | null,
  state: Field<string[]>['state'] = 'needs_confirmation',
  evidence: string[] = ['original optional text'],
): Field<string[]> {
  return { value, state, source: 'typed', evidence, findings, version: 1, confirmedVersion: null, confirmedAt: null };
}

function finding(concept: string, status: FindingStatus, context: FindingContext, evidence: string): ReportedFinding {
  return { concept, status, context, evidence: [evidence] };
}

function withBP(systolic: number, diastolic: number): EngineState {
  return replaceFieldCandidate(engineFor('P01'), 'bp', candidate({ systolic, diastolic }, `BP ${systolic} by ${diastolic}`));
}

/* ------------------------------------------------------------------------------------------ */
/* 1. Parser: present bleeding and BP-symptom reports must never be silently dropped          */
/* ------------------------------------------------------------------------------------------ */

describe('parser: present facts hidden by cues in the same clause', () => {
  it.each([
    ['Bleeding hai ANM ko batana hai', 'bleeding'],
    ['khoon aa raha hai ANM ko batana hai', 'bleeding'],
    ['Bleeding hai ANM se baat ki', 'bleeding'],
    ['Bleeding hai dhyan rakhna', 'bleeding'],
    ['Bleeding hai jaankari di', 'bleeding'],
    ['ब्लीडिंग है ANM को बताना है', 'bleeding'],
    ['Sir dard hai ANM ko batana hai', 'headache'],
  ])('FIXED (D1): [S0] "%s" keeps %s present (not not_reported)', (text, concept) => {
    expect(statuses(parseOnly(text).fields.symptoms)[concept]).toBe('present');
  });

  it.each([
    ['Bleeding hai ANM ko batana hai'],
    ['khoon aa raha hai ANM ko batana hai'],
  ])('FIXED (D1): [S0] "%s" raises BLEEDING_REVIEW', (text) => {
    expect(flagsForText(text)).toContain('BLEEDING_REVIEW');
  });

  it('FIXED (D1): [S0] "BP 150/100, sir dard hai ANM ko batana hai" raises BP_WITH_SYMPTOMS', () => {
    expect(flagsForText('BP 150/100, sir dard hai ANM ko batana hai')).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
  });

  it('a bleeding instruction after a comma does not hide a present bleeding in the same sentence', () => {
    expect(statuses(parseOnly('Bleeding hai, ANM ko batana hai').fields.symptoms).bleeding).toBe('present');
  });
});

describe('parser: unknown and negated facts must not become affirmative or absent', () => {
  it('FIXED (D3): [S0] "Bleeding aur khoon nahi hai" must not state bleeding present (no BLEEDING_REVIEW)', () => {
    const status = statuses(parseOnly('Bleeding aur khoon nahi hai').fields.symptoms).bleeding;
    expect(status).not.toBe('present');
    expect(flagsOf(applyText('Bleeding aur khoon nahi hai'))).not.toContain('BLEEDING_REVIEW');
  });

  it('FIXED (D2): [S0] "bleeding ka pata nahi" is unknown, so bleeding must be ambiguous, not absent', () => {
    expect(statuses(parseOnly('bleeding ka pata nahi').fields.symptoms).bleeding).toBe('ambiguous');
  });

  it('FIXED (D2): [S0] "bleeding ka pata nahi hai, BP 150 by 100" does not record bleeding as explicitly absent', () => {
    expect(statuses(parseOnly('bleeding ka pata nahi hai, BP 150 by 100').fields.symptoms).bleeding).not.toBe('absent');
  });

  it('Devanagari "पता नहीं" is already ambiguous (pass control for the Roman gap above)', () => {
    expect(statuses(parseOnly('ब्लीडिंग का पता नहीं है').fields.symptoms).bleeding).toBe('ambiguous');
  });
});

describe('parser: symptom alias coverage that drops real bleeding/headache reports', () => {
  it.each([
    ['blood aa raha hai', 'bleeding'],
    ['khoon behna shuru hua', 'bleeding'],
    ['sir mein dard hai', 'headache'],
  ])('FIXED (D4): [S0] "%s" is recognised as a present %s report', (text, concept) => {
    expect(statuses(parseOnly(text).fields.symptoms)[concept]).toBe('present');
  });
});

describe('parser: medicine forms that are silently dropped', () => {
  it.each([
    ['TT lagaya', 'TT', 'present'],
    ['TT lagaya hai', 'TT', 'present'],
    ['IFA diye', 'IFA', 'present'],
    ['IFA aur TT diye', 'IFA', 'present'],
    ['IFA aur TT diye', 'TT', 'present'],
    ['IFA aur TT dono diye', 'TT', 'present'],
    ['TT nahi lagaya, IFA diya', 'TT', 'absent'],
  ])('FIXED (D5/D7): [S1] "%s" gives %s %s (not not_reported)', (text, concept, expected) => {
    expect(statuses(parseOnly(text).fields.medicinesGiven)[concept]).toBe(expected);
  });

  it.each([
    ['IFA de diya aur TT bhi', 'TT'],
    ['IFA kal diya', 'IFA'],
  ])('FIXED (D6/D7): [S1] "%s" never leaves %s as a silent not_reported', (text, concept) => {
    expect(['present', 'ambiguous']).toContain(statuses(parseOnly(text).fields.medicinesGiven)[concept]);
  });

  it('FIXED (D5): [S1] "TT lagaya, IFA dena hai" records TT as given', () => {
    expect(statuses(parseOnly('TT lagaya, IFA dena hai').fields.medicinesGiven).TT).toBe('present');
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 2. Parser: paraphrases and word order that must keep their correct status (pass controls)  */
/* ------------------------------------------------------------------------------------------ */

describe('parser: paraphrase controls (must pass)', () => {
  it.each([
    ['ANM ko batana agar khoon aa raha ho', { bleeding: 'not_reported' }],
    ['bleeding hone pe turant batana', { bleeding: 'not_reported' }],
    ['sir dard ki shikayat hai', { headache: 'present' }],
    ['kal se bukhaar hai', { fever: 'present' }],
    ['bleeding nahi, soojan haan', { bleeding: 'absent', swelling: 'present' }],
    ['ब्लीडिंग नहीं है, सूजन है', { bleeding: 'absent', swelling: 'present' }],
    ['खून आ रहा है', { bleeding: 'present' }],
    ['ब्लीडिंग होने पर बताना', { bleeding: 'not_reported' }],
    ['ब्लीडिंग हो सकती है', { bleeding: 'ambiguous' }],
    ['ब्लीडिंग है', { bleeding: 'present' }],
    ['सिर दर्द है', { headache: 'present' }],
    ['BLEEDING HAI', { bleeding: 'present' }],
    ['Bleeding hai soojan nahi hai', { bleeding: 'present', swelling: 'absent' }],
    ['Bleeding nahi hai sir dard hai', { bleeding: 'absent', headache: 'present' }],
    ['Soojan aur bleeding nahi hai', { swelling: 'absent', bleeding: 'absent' }],
    ['Bleeding ya soojan nahi hai', { bleeding: 'ambiguous', swelling: 'ambiguous' }],
    ['Bleeding nahi, bleeding hai', { bleeding: 'ambiguous' }],
    ['Kya bleeding hai?', { bleeding: 'ambiguous' }],
    ['Sir dard hai ya nahi', { headache: 'ambiguous' }],
    ['pehle bleeding hui thi, ab nahi hai', { bleeding: 'ambiguous' }],
    ['sir dard tha, ab nahi hai', { headache: 'ambiguous' }],
    ['jab se bleeding ho rahi hai', { bleeding: 'present' }],
    ['Sirf IFA diya', {}],
  ] as const)('"%s" symptom statuses', (text, expected) => {
    const actual = statuses(parseOnly(text).fields.symptoms);
    if (Object.keys(expected).length === 0) {
      expect(actual).toEqual({});
      return;
    }
    for (const [concept, status] of Object.entries(expected)) {
      expect(actual[concept], `${concept} in ${text}`).toBe(status);
    }
  });

  it('"jab se bleeding ho rahi hai" is never silently not_reported', () => {
    expect(statuses(parseOnly('jab se bleeding ho rahi hai').fields.symptoms).bleeding).not.toBe('not_reported');
  });

  it.each([
    ['IFA diya? ', 'IFA', 'ambiguous'],
    ['IFA diya ya nahi', 'IFA', 'ambiguous'],
    ['IFA ya TT diya', 'IFA', 'ambiguous'],
    ['IFA ya TT diya', 'TT', 'ambiguous'],
    ['IFA aur TT de diya', 'IFA', 'present'],
    ['IFA aur TT de diya', 'TT', 'present'],
    ['IFA, TT de diya', 'IFA', 'present'],
    ['IFA, TT de diya', 'TT', 'present'],
    ['IFA de diya, TT kal dena hai', 'TT', 'not_reported'],
    ['IFA aur TT nahi diya', 'IFA', 'absent'],
    ['IFA aur TT nahi diya', 'TT', 'absent'],
    ['IFA aur TT ke baare mein baat ki', 'TT', 'not_reported'],
    ['IFA aur TT kal dena hai', 'IFA', 'not_reported'],
    ['IFA diya hai', 'IFA', 'present'],
    ['आईएफए दिया', 'IFA', 'present'],
    ['TT nahi diya', 'TT', 'absent'],
    ['IFA diya, TT nahi diya', 'TT', 'absent'],
  ] as const)('medicine "%s" gives %s %s', (text, concept, expected) => {
    expect(statuses(parseOnly(text).fields.medicinesGiven)[concept]).toBe(expected);
  });

  it('a multi-word symptom in Devanagari with a preposed negative is attributed, not dropped', () => {
    expect(statuses(parseOnly('नहीं, सिर दर्द है').fields.symptoms).headache).toBe('present');
  });

  it('"IFA diya ya nahi" and "IFA diya?" carry the question context', () => {
    expect(parseOnly('IFA diya ya nahi').fields.medicinesGiven.findings?.[0]?.context).toBe('question');
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 3. BP flags combined with each non-present symptom status                                   */
/* ------------------------------------------------------------------------------------------ */

describe('BP flags combined with symptom statuses', () => {
  it.each([
    ['BP 150/100, sir dard ho sakta hai', ['BP_REVIEW']],
    ['BP 150/100, sir dard ho to batana', ['BP_REVIEW']],
    ['BP 150/100, sir dard nahi hai', ['BP_REVIEW']],
    ['BP 150/100, sir dard tha, ab nahi hai', ['BP_REVIEW']],
    ['BP 150/100, sir dard hai ya nahi', ['BP_REVIEW']],
    ['BP 150/100, sir dard hai', ['BP_REVIEW', 'BP_WITH_SYMPTOMS']],
    ['BP 150/100, sir dard hai, bleeding nahi hai', ['BP_REVIEW', 'BP_WITH_SYMPTOMS']],
    ['BP 150/100, bleeding ho sakti hai', ['BP_REVIEW']],
    ['BP 150/100, bleeding ke baare mein baat ki', ['BP_REVIEW']],
    ['BP 150/100, bleeding hone par batana', ['BP_REVIEW']],
    ['BP 150/100, bleeding nahi hai', ['BP_REVIEW']],
    ['BP 150/100, bleeding hai', ['BP_REVIEW', 'BLEEDING_REVIEW']],
    ['BP 150/100, bleeding hai ya nahi', ['BP_REVIEW']],
    ['BP 120 by 80, sir dard hai', []],
    ['BP 120 by 80, bleeding hai', ['BLEEDING_REVIEW']],
    ['BP 130 by 90', ['BP_REVIEW']],
    ['BP 139 by 89, sir dard hai', []],
    ['BP 140 by 85, sir dard hai', ['BP_REVIEW', 'BP_WITH_SYMPTOMS']],
  ])('"%s" flags %j', (text, expected) => {
    expect(flagsForText(text)).toEqual(expected);
  });

  it('the submitted sample is still BP_REVIEW only (swelling and IFA raise no flag)', () => {
    expect(flagsForText(PRIMARY_TRANSCRIPT)).toEqual(['BP_REVIEW']);
  });

  it('normal sample BP 120 by 80 raises no BP_REVIEW', () => {
    expect(flagsForText(NORMAL_TRANSCRIPT)).toEqual([]);
  });

  it('BP 13 by 90 with a present headache is never save-eligible and raises no BP flag', () => {
    const state = applyText('BP 13 by 90, sir dard hai');
    expect(state.visit.bp.state).toBe('invalid');
    expect(flagsOf(state)).toEqual([]);
    expect(beginConfirmation(state, 'bp').activePrompt).toBeNull();
    expect(saveCodes(acknowledged(state))).toContain('REQUIRED_FIELD_INVALID');
    expect(getSaveEligibility(acknowledged(state)).eligible).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 4. The submitted sample end to end                                                          */
/* ------------------------------------------------------------------------------------------ */

describe('submitted sample end to end', () => {
  it('extracts the fixed values and stays blocked until every required field is confirmed', () => {
    const state = applyText(PRIMARY_TRANSCRIPT);
    expect(state.visit.monthsPregnant.value).toBe(7);
    expect(state.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(state.visit.followUpDate.value).toBe('2026-12-04');
    expect(state.visit.symptoms.value).toEqual(['swelling']);
    expect(statuses(state.visit.symptoms)).toEqual({ swelling: 'present' });
    expect(state.visit.medicinesGiven.value).toEqual(['IFA']);
    expect(statuses(state.visit.medicinesGiven)).toEqual({ IFA: 'present' });
    expect(flagsOf(state)).toEqual(['BP_REVIEW']);

    const unconfirmed = getSaveEligibility(acknowledged(state));
    expect(unconfirmed.eligible).toBe(false);
    expect(unconfirmed.reasons.filter(({ code }) => code === 'REQUIRED_FIELD_UNCONFIRMED').map(({ field }) => field))
      .toEqual(['bp', 'monthsPregnant', 'followUpDate']);
    expect(validateForFinalization(state).ok).toBe(false);
  });

  it('becomes save-eligible only after every required confirmation and the final acknowledgement', () => {
    const ready = acknowledged(confirmRequired(applyText(PRIMARY_TRANSCRIPT)));
    expect(getSaveEligibility(ready).eligible).toBe(true);
    expect(validateForFinalization(ready).ok).toBe(true);
  });

  it('a result from a different patient cannot satisfy the save gate of this one', () => {
    const p05 = engineFor('P05');
    const p01Result = parseFull(engineFor('P01'), PRIMARY_TRANSCRIPT);
    const outcome = tryApplyParseResult(p05, p01Result.result);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.state.visit.bp.value).toBeNull();
    expect(getSaveEligibility(acknowledged(outcome.state)).eligible).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 5. Identity and binding attempts                                                            */
/* ------------------------------------------------------------------------------------------ */

const REASON_FOR_KEY = {
  draftId: 'DRAFT_MISMATCH',
  beneficiaryId: 'BENEFICIARY_MISMATCH',
  sessionId: 'SESSION_MISMATCH',
  requestId: 'REQUEST_SUPERSEDED',
} as const;

describe('identity: forging one origin field at a time', () => {
  it.each(Object.keys(REASON_FOR_KEY) as (keyof typeof REASON_FOR_KEY)[])(
    'forging only %s from another engine origin is rejected with no mutation',
    (key) => {
      const other = beginParseRequest(engineFor('P01', 'sess-P01'));
      const target = beginParseRequest(engineFor('P05', 'sess-P05'));
      const result = parseVisit(PRIMARY_TRANSCRIPT, { draft: target.state.visit, source: 'typed', origin: target.origin });
      const tampered = { ...result, origin: { ...target.origin, [key]: other.origin[key] } };
      const before = structuredClone(target.state);
      const outcome = tryApplyParseResult(target.state, tampered);
      expect(outcome.outcome).toBe('rejected');
      expect(outcome.reason).toBe(REASON_FOR_KEY[key]);
      expect(outcome.state).toBe(target.state);
      expect(structuredClone(target.state)).toEqual(before);
    },
  );

  it('an origin with an added targeted field key is treated as a targeted origin and rejected by a full apply', () => {
    const begun = beginParseRequest(engineFor('P01'));
    const result = parseVisit(PRIMARY_TRANSCRIPT, { draft: begun.state.visit, source: 'typed', origin: begun.origin });
    const before = structuredClone(begun.state);
    const outcome = tryApplyParseResult(begun.state, { ...result, origin: { ...begun.origin, field: 'bp' } } as never);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('REQUEST_KIND_MISMATCH');
    expect(outcome.state).toBe(begun.state);
    expect(structuredClone(begun.state)).toEqual(before);
  });
});

describe('identity: wrong result kind and stale request', () => {
  it('a targeted result passed to the full apply is rejected with the identical state', () => {
    const begun = beginTargetedParseRequest(engineFor('P01'), 'bp');
    const targeted = parseTargetedField('bp', '126 by 84', { draft: begun.state.visit, source: 'typed', origin: begun.origin });
    const outcome = tryApplyParseResult(begun.state, targeted as never);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('REQUEST_KIND_MISMATCH');
    expect(outcome.state).toBe(begun.state);
  });

  it('a full result passed to the targeted apply is rejected with the identical state', () => {
    const { state, result } = parseFull(engineFor('P01'), PRIMARY_TRANSCRIPT);
    const outcome = tryApplyTargetedParseResult(state, result as never);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('REQUEST_KIND_MISMATCH');
    expect(outcome.state).toBe(state);
  });

  it('a result cancelled, then a new request begun, is superseded and does not apply', () => {
    const first = parseFull(engineFor('P01'), PRIMARY_TRANSCRIPT);
    const cancelled = cancelParseRequest(first.state);
    const second = parseFull(cancelled, PRIMARY_TRANSCRIPT);
    const outcome = tryApplyParseResult(second.state, first.result);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('REQUEST_SUPERSEDED');
    expect(outcome.state).toBe(second.state);
    expect(tryApplyParseResult(second.state, second.result).outcome).toBe('applied');
  });

  it('a result delivered after the engine was rebuilt for a replacement draft is rejected', () => {
    const old = parseFull(engineFor('P01', 'sess-2', 'draft-1'), PRIMARY_TRANSCRIPT);
    const replacement = engineFor('P01', 'sess-2', 'draft-2');
    const outcome = tryApplyParseResult(replacement, old.result);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('DRAFT_MISMATCH');
    expect(outcome.state).toBe(replacement);
  });

  it('a result with its origin stripped after parse is rejected as ORIGIN_MISSING', () => {
    const { state, result } = parseFull(engineFor('P01'), PRIMARY_TRANSCRIPT);
    const outcome = tryApplyParseResult(state, { ...result, origin: undefined });
    expect(outcome.reason).toBe('ORIGIN_MISSING');
    expect(outcome.state).toBe(state);
  });
});

describe('identity: mutating a parsed candidate before apply', () => {
  it('a forged confirmed state on a parsed BP candidate is re-derived and stays unconfirmed', () => {
    const { state, result } = parseFull(engineFor('P01'), PRIMARY_TRANSCRIPT);
    result.fields.bp = { ...result.fields.bp, state: 'confirmed', confirmedVersion: 1, confirmedAt: fixedClock().toISOString() };
    const applied = tryApplyParseResult(state, result);
    expect(applied.outcome).toBe('applied');
    expect(applied.state.visit.bp.state).toBe('needs_confirmation');
    expect(applied.state.visit.bp.confirmedVersion).toBeNull();
    expect(getSaveEligibility(acknowledged(applied.state)).reasons.some(({ code, field }) => code === 'REQUIRED_FIELD_UNCONFIRMED' && field === 'bp')).toBe(true);
  });

  it('a BP candidate mutated to an impossible value becomes invalid and blocks save', () => {
    const { state, result } = parseFull(engineFor('P01'), PRIMARY_TRANSCRIPT);
    result.fields.bp = { ...result.fields.bp, value: { systolic: 13, diastolic: 90 } };
    const applied = tryApplyParseResult(state, result).state;
    expect(applied.visit.bp.state).toBe('invalid');
    expect(saveCodes(acknowledged(applied))).toContain('REQUIRED_FIELD_INVALID');
  });

  it('a symptom value mutated to contradict its findings is invalid and raises no BLEEDING_REVIEW', () => {
    const { state, result } = parseFull(engineFor('P01'), 'Sir dard hai, bleeding nahi hai');
    result.fields.symptoms = { ...result.fields.symptoms, value: ['bleeding', 'headache'] };
    const applied = tryApplyParseResult(state, result).state;
    expect(applied.visit.symptoms.state).toBe('invalid');
    expect(flagsOf(applied)).not.toContain('BLEEDING_REVIEW');
    expect(saveCodes(acknowledged(applied))).toContain('OPTIONAL_FIELD_INVALID');
  });
});

describe('identity: stale in-flight results after an engine rebuild with a reused session ID', () => {
  // KNOWN LIMITATION (lead decision, D11): request IDs are deterministic (required by U25), so
  // isolation across rebuilt engines for the SAME draft and patient relies on the documented
  // caller contract of a fresh unique session ID per engine (Phase 3: one UUID per capture
  // session). Cross-patient and cross-draft results are still rejected. `it.fails` keeps this
  // visible: if the behaviour changes, this test turns red and the limitation must be revisited.
  it.fails('KNOWN LIMITATION: [S2] an old in-flight result is rejected after the engine is rebuilt with the same session ID', () => {
    const old = parseFull(engineFor('P01', 'sess-REUSED'), 'Bleeding hai');
    const rebuilt = beginParseRequest(engineFor('P01', 'sess-REUSED'));
    const outcome = tryApplyParseResult(rebuilt.state, old.result);
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.state).toBe(rebuilt.state);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 6. Optional-finding bypass attempts                                                         */
/* ------------------------------------------------------------------------------------------ */

describe('optional findings: hand-built fields cannot bypass validation or flags', () => {
  it('value says bleeding but its finding says absent: invalid, no BLEEDING_REVIEW, save blocked', () => {
    const forged = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField(
      [finding('bleeding', 'absent', 'negated', 'bleeding nahi hai')], ['bleeding'],
    ));
    expect(forged.visit.symptoms.state).toBe('invalid');
    expect(flagsOf(forged)).toEqual(['BP_REVIEW']);
    expect(saveCodes(acknowledged(forged))).toContain('OPTIONAL_FIELD_INVALID');
  });

  it('a present bleeding finding with no evidence is invalid and raises nothing', () => {
    const forged = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField(
      [{ concept: 'bleeding', status: 'present', context: 'reported', evidence: [] }], ['bleeding'],
    ));
    expect(forged.visit.symptoms.state).toBe('invalid');
    expect(flagsOf(forged)).toEqual(['BP_REVIEW']);
  });

  it('a whitespace-only evidence string on a present finding is invalid', () => {
    const forged = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField(
      [{ concept: 'bleeding', status: 'present', context: 'reported', evidence: ['   '] }], ['bleeding'],
    ));
    expect(forged.visit.symptoms.state).toBe('invalid');
    expect(flagsOf(forged)).toEqual(['BP_REVIEW']);
  });

  it('an unknown concept is invalid, and is never a symptom value', () => {
    const forged = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField(
      [finding('diagnosis', 'present', 'reported', 'diagnosis present')], ['diagnosis'],
    ));
    expect(forged.visit.symptoms.state).toBe('invalid');
    expect(saveCodes(acknowledged(forged))).toContain('OPTIONAL_FIELD_INVALID');
  });

  it('the general-absence sentinel can never be present', () => {
    const forged = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField(
      [finding('all_symptoms_absent', 'present', 'reported', 'koi lakshan nahi')], [],
    ));
    expect(forged.visit.symptoms.state).toBe('invalid');
  });

  it('the general-absence sentinel never appears as a medicine', () => {
    const forged = replaceFieldCandidate(withBP(150, 100), 'medicinesGiven', optionalField(
      [finding('all_symptoms_absent', 'absent', 'negated', 'koi dawa nahi')], [],
    ));
    expect(forged.visit.medicinesGiven.state).toBe('invalid');
  });

  it('an unresolved bleeding finding never appears in value or raises a flag', () => {
    const base = withBP(150, 100);
    const correct = replaceFieldCandidate(base, 'symptoms', optionalField(
      [finding('bleeding', 'unresolved', 'acknowledged_unknown', 'pata nahi'), finding('swelling', 'present', 'reported', 'soojan hai')],
      ['swelling'],
    ));
    expect(correct.visit.symptoms.value).toEqual(['swelling']);
    expect(flagsOf(correct)).toEqual(['BP_REVIEW']);
    const forged = replaceFieldCandidate(base, 'symptoms', optionalField(
      [finding('bleeding', 'unresolved', 'acknowledged_unknown', 'pata nahi')], ['bleeding'],
    ));
    expect(forged.visit.symptoms.state).toBe('invalid');
    expect(flagsOf(forged)).toEqual(['BP_REVIEW']);
  });

  it('an ambiguous finding claimed as needs_confirmation is re-derived to ambiguous and blocks save', () => {
    const claimed = replaceFieldCandidate(engineFor('P01'), 'symptoms', optionalField(
      [finding('bleeding', 'ambiguous', 'uncertain', 'bleeding ho sakti hai')], null, 'needs_confirmation',
    ));
    expect(claimed.visit.symptoms.state).toBe('ambiguous');
    expect(saveCodes(acknowledged(claimed))).toContain('OPTIONAL_FIELD_UNRESOLVED');
  });

  it('a medicine finding with a symptom concept is invalid', () => {
    const forged = replaceFieldCandidate(engineFor('P01'), 'medicinesGiven', optionalField(
      [finding('bleeding', 'present', 'reported', 'khoon aaya')], ['bleeding'],
    ));
    expect(forged.visit.medicinesGiven.state).toBe('invalid');
  });
});

describe('optional findings: resolveOptionalFinding rejects bad resolutions without mutation', () => {
  const ambiguousBleeding = (): EngineState => replaceFieldCandidate(engineFor('P01'), 'symptoms', optionalField(
    [finding('bleeding', 'ambiguous', 'uncertain', 'bleeding ho sakta hai')], null, 'ambiguous',
  ));

  const request = (state: EngineState, change: Partial<OptionalFindingResolutionRequest> = {}): OptionalFindingResolutionRequest => ({
    draftId: state.visit.id,
    beneficiaryId: state.visit.beneficiaryId,
    sessionId: state.sessionId,
    field: 'symptoms',
    fieldVersion: state.visit.symptoms.version,
    concept: 'bleeding',
    resolution: 'present',
    source: 'typed',
    evidence: 'haan',
    ...change,
  });

  it.each([
    ['a concept that is not_reported', 'Bleeding ke baare mein baat ki', 'bleeding'],
    ['a concept that is absent', 'Bleeding nahi hai', 'bleeding'],
  ])('rejects a present resolution on %s', (_label, text, concept) => {
    const state = applyText(text);
    const before = structuredClone(state);
    const outcome = resolveOptionalFinding(state, request(state, { concept }));
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.state).toBe(state);
    expect(structuredClone(state)).toEqual(before);
  });

  it('rejects a resolution on a field whose findings are invalid', () => {
    const forged = replaceFieldCandidate(engineFor('P01'), 'symptoms', optionalField(
      [finding('bleeding', 'ambiguous', 'uncertain', 'x')], ['bleeding'], 'ambiguous',
    ));
    const outcome = resolveOptionalFinding(forged, request(forged));
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('FINDINGS_INVALID');
    expect(outcome.state).toBe(forged);
  });

  it('rejects an unknown source', () => {
    const state = ambiguousBleeding();
    const outcome = resolveOptionalFinding(state, request(state, { source: 'remote' as never }));
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.state).toBe(state);
  });

  it('FIXED (D10): [S2] resolving the general-absence sentinel to present is rejected, not applied', () => {
    const state = replaceFieldCandidate(engineFor('P01'), 'symptoms', optionalField(
      [finding('all_symptoms_absent', 'ambiguous', 'uncertain', 'shayad koi lakshan nahi')], null, 'ambiguous',
    ));
    const outcome = resolveOptionalFinding(state, request(state, { concept: 'all_symptoms_absent', resolution: 'present' }));
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.state).toBe(state);
  });

  it('resolving the general-absence sentinel to absent is applied and gives an empty value', () => {
    const state = replaceFieldCandidate(engineFor('P01'), 'symptoms', optionalField(
      [finding('all_symptoms_absent', 'ambiguous', 'uncertain', 'shayad koi lakshan nahi')], null, 'ambiguous',
    ));
    const outcome = resolveOptionalFinding(state, request(state, { concept: 'all_symptoms_absent', resolution: 'absent' }));
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.symptoms).toMatchObject({ value: [], state: 'needs_confirmation' });
  });
});

describe('optional findings: acknowledgement cannot save an ambiguous optional field', () => {
  it('ambiguous symptoms with every required field confirmed and optional acknowledged stay blocked', () => {
    const base = confirmRequired(applyText('Saat mahine, BP 120 by 80, ek hafte baad follow-up. Bleeding hai, bleeding nahi hai.'));
    const ready = acknowledged(base);
    expect(ready.acknowledgement?.optional).toBe(true);
    const eligibility = getSaveEligibility(ready);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons).toContainEqual(expect.objectContaining({ code: 'OPTIONAL_FIELD_UNRESOLVED', field: 'symptoms' }));
  });

  it('ambiguous medicines (IFA ya TT) stay blocked after acknowledgement', () => {
    const base = confirmRequired(applyText('Saat mahine, BP 120 by 80, ek hafte baad follow-up. IFA ya TT diya.'));
    const ready = acknowledged(base);
    expect(saveCodes(ready)).toContain('OPTIONAL_FIELD_UNRESOLVED');
    expect(getSaveEligibility(ready).eligible).toBe(false);
  });

  it('acknowledging with optional:false leaves a needs_confirmation optional field unconfirmed', () => {
    const base = applyText(PRIMARY_TRANSCRIPT);
    const ready = acknowledgeFinalReview(confirmRequired(base), { ...ACK_ALL, optional: false }, fixedClock);
    expect(saveCodes(ready)).toEqual(expect.arrayContaining(['OPTIONAL_ACK_REQUIRED', 'OPTIONAL_FIELD_UNCONFIRMED']));
  });

  it('a forged confirmed symptom state with an ambiguous finding is blocked through the public API', () => {
    const ready = confirmRequired(applyText(PRIMARY_TRANSCRIPT));
    const claimed = replaceFieldCandidate(ready, 'symptoms', optionalField(
      [finding('bleeding', 'ambiguous', 'uncertain', 'shayad'), finding('swelling', 'present', 'reported', 'soojan hai')],
      ['swelling'], 'confirmed',
    ));
    expect(claimed.visit.symptoms.state).toBe('ambiguous');
    expect(saveCodes(acknowledged(claimed))).toContain('OPTIONAL_FIELD_UNRESOLVED');
    expect(getSaveEligibility(acknowledged(claimed)).eligible).toBe(false);
  });
});

describe('optional findings: the required-field save gate holds after all of this', () => {
  it('a forged confirmed required field without a receipt still fails the save gate', () => {
    const state = applyText(PRIMARY_TRANSCRIPT);
    const bp = state.visit.bp;
    const forged: EngineState = {
      ...state,
      visit: { ...state.visit, bp: { ...bp, state: 'confirmed', confirmedVersion: bp.version, confirmedAt: fixedClock().toISOString() } },
    };
    const eligibility = getSaveEligibility(acknowledged(forged));
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons).toContainEqual(expect.objectContaining({ code: 'CONFIRMATION_MISMATCH', field: 'bp' }));
  });

  it('acknowledging all sections without any confirmation is rejected for every required field', () => {
    const state = applyText(PRIMARY_TRANSCRIPT);
    const reasons = getSaveEligibility(acknowledged(state)).reasons.filter(({ code }) => code === 'REQUIRED_FIELD_UNCONFIRMED');
    expect(reasons.map(({ field }) => field)).toEqual(REQUIRED_FIELD_ORDER as readonly RequiredField[]);
  });

  it('a confirmation on one field does not satisfy the others', () => {
    const state = applyText(PRIMARY_TRANSCRIPT);
    const prompted = beginConfirmation(state, 'bp');
    const after = respondToConfirmation(prompted, { ...prompted.activePrompt!, response: 'haan' }, fixedClock).state;
    const fields = getSaveEligibility(acknowledged(after)).reasons.filter(({ code }) => code === 'REQUIRED_FIELD_UNCONFIRMED').map(({ field }) => field);
    expect(fields).toEqual(['monthsPregnant', 'followUpDate']);
  });

  it('a stale acknowledgement from before a later field edit is rejected', () => {
    const state = acknowledged(confirmRequired(applyText(PRIMARY_TRANSCRIPT)));
    expect(getSaveEligibility(state).eligible).toBe(true);
    const edited = replaceFieldCandidate(state, 'followUpDate', candidate('2026-12-05', 'ek hafte baad'));
    expect(getSaveEligibility(edited).reasons.map(({ code }) => code)).toEqual(expect.arrayContaining(['REQUIRED_FIELD_UNCONFIRMED']));
    expect(getSaveEligibility(edited).eligible).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 7. Save gate integrity for optional state set directly on the engine object                 */
/* ------------------------------------------------------------------------------------------ */

describe('save gate: optional status is re-derived from findings', () => {
  it('FIXED (D9): [S1] a rehydrated engine whose ambiguous symptoms are labelled confirmed must not be save-eligible', () => {
    const ready = confirmRequired(applyText(PRIMARY_TRANSCRIPT));
    const ambiguous = replaceFieldCandidate(ready, 'symptoms', optionalField(
      [finding('bleeding', 'ambiguous', 'uncertain', 'bleeding ho sakti hai'), finding('swelling', 'present', 'reported', 'soojan hai')],
      ['swelling'], 'ambiguous',
    ));
    expect(ambiguous.visit.symptoms.state).toBe('ambiguous');
    const rehydrated: EngineState = {
      ...ambiguous,
      visit: {
        ...ambiguous.visit,
        symptoms: { ...ambiguous.visit.symptoms, state: 'confirmed', confirmedVersion: ambiguous.visit.symptoms.version, confirmedAt: fixedClock().toISOString() },
      },
    };
    const eligibility = getSaveEligibility(acknowledged(rehydrated));
    expect(eligibility.eligible).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------ */
/* 8. Full-engine helpers used elsewhere, sanity on the same paths                             */
/* ------------------------------------------------------------------------------------------ */

describe('targeted symptom answer must not silently remove unrelated present symptoms', () => {
  it('FIXED (D8): [S1] a targeted symptoms answer "Bleeding hai" keeps the earlier present headache (BP_WITH_SYMPTOMS input)', () => {
    const full = processTranscript(engineFor('P01'), 'BP 150/100, sir dard hai, soojan hai', 'typed');
    expect(full.outcome).toBe('applied');
    expect(full.state.visit.symptoms.value).toEqual(['headache', 'swelling']);
    const answer = processTargetedAnswer(full.state, 'symptoms', 'Bleeding hai', 'typed');
    expect(answer.outcome).toBe('applied');
    expect(answer.state.visit.symptoms.value).toContain('headache');
  });
});

describe('round 2 adversarial', () => {
  describe('predicateCut must not create false affirmatives', () => {
    it.each([
      ['Bleeding hone par hai to batana'],
      ['bleeding ho to batana hai'],
      ['agar bleeding hai to ANM ko batana'],
      ['Bleeding nahi hai, hone par batana'],
      ['bleeding hai ya nahi, ANM ko batana'],
      ['अगर खून आ रहा है तो बताना'],
    ])('"%s" never makes bleeding present and raises no BLEEDING_REVIEW', (text) => {
      expect(statuses(parseOnly(text).fields.symptoms).bleeding).not.toBe('present');
      expect(flagsForText(text)).not.toContain('BLEEDING_REVIEW');
    });

    it('"bleeding hai ya nahi, ANM ko batana" is ambiguous, not absent or present', () => {
      expect(statuses(parseOnly('bleeding hai ya nahi, ANM ko batana').fields.symptoms).bleeding).toBe('ambiguous');
    });

    it('"Bleeding nahi hai, hone par batana" stays absent (established negative kept)', () => {
      expect(statuses(parseOnly('Bleeding nahi hai, hone par batana').fields.symptoms).bleeding).toBe('absent');
    });

    it('"agar bleeding hai to ANM ko batana hai aur sir dard hai" keeps headache present and bleeding not present', () => {
      const map = statuses(parseOnly('agar bleeding hai to ANM ko batana hai aur sir dard hai').fields.symptoms);
      expect(map.headache).toBe('present');
      expect(map.bleeding).not.toBe('present');
    });

    it('a present bleeding followed by a conditional instruction is still present', () => {
      expect(statuses(parseOnly('Bleeding hai, agar sir dard ho to batana').fields.symptoms).bleeding).toBe('present');
    });
  });

  describe('bareBeforeCoordinatedPredicate keeps genuine coordinated reports', () => {
    it.each([
      ['soojan aur sir dard hai', { swelling: 'present', headache: 'present' }],
      ['bleeding aur bukhaar hai', { bleeding: 'present', fever: 'present' }],
      ['soojan, bukhaar aur sir dard hai', { swelling: 'present', fever: 'present', headache: 'present' }],
      ['bleeding aur bukhaar nahi hai', { bleeding: 'absent', fever: 'absent' }],
    ])('"%s"', (text, expected) => {
      const map = statuses(parseOnly(text).fields.symptoms);
      for (const [concept, status] of Object.entries(expected)) expect(map[concept], `${concept} in ${text}`).toBe(status);
    });

    it('"soojan aur sir dard hai" with BP 150/100 raises BP_WITH_SYMPTOMS', () => {
      expect(flagsForText('BP 150/100, soojan aur sir dard hai')).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
    });
  });

  describe('medicine edge cases', () => {
    it.each([
      ['IFA aur TT dono diye gaye', 'IFA', ['present']],
      ['IFA aur TT dono diye gaye', 'TT', ['present']],
      ['IFA de diya hai aur TT kal denge', 'IFA', ['present']],
      ['IFA de diya hai aur TT kal denge', 'TT', ['not_reported']],
      ['IFA kal diya tha', 'IFA', ['present', 'ambiguous']],
    ])('"%s" gives %s one of %j', (text, concept, allowed) => {
      expect(allowed).toContain(statuses(parseOnly(text).fields.medicinesGiven)[concept]);
    });
  });

  it('FIXED (N1): [S2] "TT lagaya jayega" (planned, future) is not_reported, not ambiguous', () => {
    expect(statuses(parseOnly('TT lagaya jayega').fields.medicinesGiven).TT).toBe('not_reported');
  });

  describe('targeted optional merge', () => {
    const sampleBase = (): EngineState => confirmRequired(applyText(PRIMARY_TRANSCRIPT));

    function targetedOptional<K extends 'symptoms' | 'medicinesGiven'>(state: EngineState, field: K, text: string) {
      const begun = beginTargetedParseRequest(state, field);
      const result = parseTargetedField(field, text, { draft: state.visit, source: 'typed', origin: begun.origin });
      return { begun, result, outcome: tryApplyTargetedParseResult(begun.state, result) };
    }

    it('a targeted medicines answer adds to the earlier IFA finding and does not drop swelling', () => {
      const after = processTargetedAnswer(sampleBase(), 'medicinesGiven', 'TT diya', 'typed');
      expect(after.outcome).toBe('applied');
      expect(after.state.visit.medicinesGiven.value).toEqual(['IFA', 'TT']);
      expect(after.state.visit.symptoms.value).toEqual(['swelling']);
    });

    it('the merged medicines field with a clean earlier value can be saved after confirmation and acknowledgement', () => {
      const after = processTargetedAnswer(sampleBase(), 'medicinesGiven', 'TT diya', 'typed').state;
      expect(getSaveEligibility(acknowledged(after)).reasons.filter(({ code }) => code.startsWith('OPTIONAL'))).toEqual([]);
      expect(getSaveEligibility(acknowledged(after)).eligible).toBe(true);
    });

    it('a replayed targeted optional answer is rejected with the identical state', () => {
      const base = sampleBase();
      const first = targetedOptional(base, 'medicinesGiven', 'TT diya');
      expect(first.outcome.outcome).toBe('applied');
      const replay = tryApplyTargetedParseResult(first.outcome.state, first.result);
      expect(replay.outcome).toBe('rejected');
      expect(replay.state).toBe(first.outcome.state);
    });

    it('a contradictory targeted answer ("IFA nahi diya" after IFA diya) leaves save blocked as unresolved', () => {
      const after = processTargetedAnswer(sampleBase(), 'medicinesGiven', 'IFA nahi diya', 'typed');
      expect(after.outcome).toBe('applied');
      expect(after.state.visit.medicinesGiven.state).toBe('ambiguous');
      expect(saveCodes(acknowledged(after.state))).toContain('OPTIONAL_FIELD_UNRESOLVED');
    });

    it('when the earlier medicines were ambiguous, a clear targeted IFA answer does not make the save eligible', () => {
      const ambiguousBase = confirmRequired(applyText('Saat mahine, BP 120 by 80, ek hafte baad follow-up. IFA ya TT diya.'));
      const after = processTargetedAnswer(ambiguousBase, 'medicinesGiven', 'IFA diya', 'typed');
      expect(after.outcome).toBe('applied');
      expect(saveCodes(acknowledged(after.state))).toContain('OPTIONAL_FIELD_UNRESOLVED');
      expect(getSaveEligibility(acknowledged(after.state)).eligible).toBe(false);
    });

    it('a targeted BP answer of 13 by 90 never makes the record save-eligible', () => {
      const after = processTargetedAnswer(sampleBase(), 'bp', 'BP 13 by 90', 'typed');
      expect(after.state.visit.bp.state).toBe('invalid');
      expect(getSaveEligibility(acknowledged(after.state)).eligible).toBe(false);
      expect(getSaveEligibility(acknowledged(after.state)).reasons.map(({ code }) => code)).toContain('REQUIRED_FIELD_INVALID');
    });
  });

  describe('re-confirmation of round-1 anchors under the new code', () => {
    it('submitted sample: values, BP_REVIEW only, blocked until confirmations', () => {
      const state = applyText(PRIMARY_TRANSCRIPT);
      expect(state.visit.monthsPregnant.value).toBe(7);
      expect(state.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
      expect(state.visit.followUpDate.value).toBe('2026-12-04');
      expect(state.visit.symptoms.value).toEqual(['swelling']);
      expect(state.visit.medicinesGiven.value).toEqual(['IFA']);
      expect(flagsOf(state)).toEqual(['BP_REVIEW']);
      expect(getSaveEligibility(acknowledged(state)).eligible).toBe(false);
      expect(getSaveEligibility(acknowledged(confirmRequired(state))).eligible).toBe(true);
    });

    it('BP 120 by 80 raises no BP flag', () => {
      expect(flagsForText(NORMAL_TRANSCRIPT)).toEqual([]);
    });

    it('BP 13 by 90 is never save-eligible, even with a confirmation attempt', () => {
      const state = applyText('BP 13 by 90, IFA diya');
      expect(beginConfirmation(state, 'bp').activePrompt).toBeNull();
      expect(getSaveEligibility(acknowledged(state)).eligible).toBe(false);
    });
  });
});

describe('sanity: applyParseResult compatibility wrapper', () => {
  it('an unbound parse result through applyParseResult leaves state untouched', () => {
    const state = engineFor('P01');
    const unbound = parseVisit(PRIMARY_TRANSCRIPT, { draft: state.visit, source: 'typed' });
    expect(applyParseResult(state, unbound)).toBe(state);
  });
});
