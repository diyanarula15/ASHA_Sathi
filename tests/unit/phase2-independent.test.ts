import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import { parseVisit, parseTargetedField } from '../../src/domain/parser/parseVisit';
import {
  acknowledgeFinalReview, applyParseResult, beginConfirmation, beginParseRequest, getSaveEligibility,
  getNextRequiredField, initializeEngine, replaceFieldCandidate, respondToConfirmation, validateForFinalization,
  type EngineState, type FinalReviewInput,
} from '../../src/domain/confirmation';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { normalizeTranscript } from '../../src/domain/language/normalize';
import { numberToHindiWords } from '../../src/domain/language/numberToWords';
import { parseNumber } from '../../src/domain/language/numbers';
import { evaluateFinalReview, evaluateProvisionalReview } from '../../src/domain/rules';
import { selectMonthlyClaims } from '../../src/domain/claims';
import { validateOptionalList } from '../../src/domain/validation';
import type { Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

const beneficiary = createBeneficiaries(fixedClock)[0]!;
const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'qa-selected-P01' });
const context = { draft, source: 'typed' as const };
const parse = (text: string) => parseVisit(text, context);
/** Setup only: binds the parse to a fresh request on this engine, as the production path does. */
const applyParse = (state: EngineState, text: string): EngineState => {
  const begun = beginParseRequest(state);
  return applyParseResult(begun.state, parseVisit(text, { ...context, origin: begun.origin }));
};
const completeText = 'Follow-up 2026-12-04; बीपी १३०/९०; सात महीने; सिर दर्द नहीं है; IFA de diya.';

function confirmed(): EngineState {
  let state = applyParse(initializeEngine(draft, 'qa-session'), completeText);
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    expect(state.activePrompt).not.toBeNull();
    const response = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, fixedClock);
    expect(response.outcome).toBe('confirmed');
    state = response.state;
  }
  return state;
}

function ready(): EngineState {
  return acknowledgeFinalReview(confirmed(), { identity: true, record: true, optional: true, notes: true }, fixedClock);
}

describe('Independent parser uncertainty and context review', () => {
  it.each(['BP 130 by 80 ya 90', 'BP 130/80 or 90', 'BP 130/80, 150/100'])('does not choose one of competing BP interpretations: %s', (text) => {
    expect(parse(text).fields.bp.state).toBe('ambiguous');
  });

  it.each(['BP 130/80 se 90', 'BP 130/80to90', 'बीपी १३०/८०से९०', 'BP 130/80-90'])('does not truncate a bounded diastolic range: %s', (text) => {
    expect(parse(text).fields.bp.state).toBe('ambiguous');
  });

  it('does not extend numeric alternatives across an unrelated field anchor', () => {
    const result = parse('BP 130/80 follow-up 7 din baad, saat mahine');
    expect(result.fields.bp.value).toEqual({ systolic: 130, diastolic: 80 });
    expect(result.fields.monthsPregnant.value).toBe(7);
    expect(result.fields.followUpDate.value).toBe('2026-12-04');
  });

  it.each(['saat ya aath mahine', '7-8 mahine', '7 se 8 mahine'])('does not select the final number in a gestation alternative/range: %s', (text) => {
    expect(parse(text).fields.monthsPregnant.state).toBe('ambiguous');
  });

  it('does not turn an unsupported fraction into the denominator as an integer month value', () => {
    expect(parse('1/2 mahine').fields.monthsPregnant.state).not.toBe('needs_confirmation');
    expect(parse('1/2 mahine').fields.monthsPregnant.value).not.toBe(2);
  });

  it.each(['saat ya aath din baad', 'follow-up 7 or 8 din baad'])('requires clarification for alternative follow-up intervals: %s', (text) => {
    expect(parse(text).fields.followUpDate.state).toBe('ambiguous');
  });

  it.each(['shayad bleeding hai', 'maybe bleeding', 'शायद सिर दर्द है'])('preserves uncertainty immediately before a symptom: %s', (text) => {
    expect(parse(text).fields.symptoms.state).toBe('ambiguous');
  });

  it('does not apply a preposed negative for the next symptom to an explicitly present previous symptom', () => {
    const result = parse('bleeding hai no sir dard');
    expect(result.fields.symptoms.state).toBe('ambiguous');
    expect(result.fields.symptoms.value).toBeNull();
    expect(result.notes).toContain('bleeding hai');
    expect(result.fields.symptoms.evidence.join(' ')).toContain('no sir dard');
  });

  it.each(['IFA diya jayega', 'TT दिया जाएगा'])('does not mark future passive administration as already given: %s', (text) => {
    expect(parse(text).fields.medicinesGiven.value).toBeNull();
    expect(parse(text).notes).toContain(text);
  });

  it('keeps unsupported units, dosage and unknown terms while never assigning patient fields', () => {
    const text = 'Sunita Mahesh P05 ANC-4, age 24, IFA 30 mg de diya; 28 hafte; foobar';
    const result = parse(text);
    expect(result.fields.bp.state).toBe('missing');
    expect(result.fields.monthsPregnant.state).toBe('missing');
    expect(result.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(result.notes).toContain('30 mg');
    expect(result.notes).toContain('28 hafte');
    expect(result.notes).toContain('foobar');
    expect(result).not.toHaveProperty('beneficiaryId');
    expect(draft.beneficiaryId).toBe('P01');
  });

  it('preserves original UTF16 evidence through fullwidth text, marks and emoji', () => {
    const text = '😀 ＢＰ １３０／९०; सात महीने; unknown ४२';
    const result = parse(text);
    expect(result.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    for (const span of result.evidenceSpans) expect(text.slice(span.start, span.end)).toBe(span.text);
    expect(result.notes).toContain('😀');
    expect(result.notes).toContain('unknown ४२');
    for (const token of normalizeTranscript(text).tokens) {
      expect(text.slice(token.start, token.end).length).toBeGreaterThan(0);
    }
  });

  it('treats target-field context explicitly and retains unrelated correction content', () => {
    const result = parseTargetedField('bp', '126 by 84; 9 mahine; IFA diya', context);
    expect(result.candidate.value).toEqual({ systolic: 126, diastolic: 84 });
    expect(result.notes).toContain('9 mahine');
    expect(result.notes).toContain('IFA diya');
    expect(result).not.toHaveProperty('fields');
  });

  it.each(['no symptoms', 'koi lakshan nahi', 'कोई लक्षण नहीं'])('represents documented general symptom absence explicitly: %s', (text) => {
    const result = parse(text);
    expect(result.fields.symptoms).toMatchObject({ value: [], state: 'needs_confirmation', confirmedVersion: null });
    expect(result.fields.symptoms.evidence.join(' ')).toContain(text);
  });

  it.each(['no medicines given', 'koi dawa nahi di', 'कोई दवा नहीं दी'])('represents documented general medicine absence explicitly: %s', (text) => {
    const result = parse(text);
    expect(result.fields.medicinesGiven).toMatchObject({ value: [], state: 'needs_confirmation', confirmedVersion: null });
    expect(result.fields.medicinesGiven.evidence.join(' ')).toContain(text);
  });

  it('keeps general negative statements scoped to their own field and marks contradictions', () => {
    const result = parse('IFA diya no symptoms');
    expect(result.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(result.fields.symptoms.value).toEqual([]);
    expect(parse('bleeding hai no symptoms').fields.symptoms.state).toBe('ambiguous');
    expect(parse('no medicines given, IFA diya').fields.medicinesGiven.state).toBe('ambiguous');
    expect(parse('maybe no medicines given').fields.medicinesGiven.state).toBe('ambiguous');
  });

  it('rejects fractional/negative numeric values without creating accepted valid suffixes', () => {
    for (const text of ['BP -130/90', 'BP 130.5/90', 'BP 130/90.5']) {
      expect(parse(text).fields.bp.state).toBe('invalid');
    }
    expect(parse('7.5 mahine').fields.monthsPregnant.state).toBe('invalid');
    expect(parse('follow-up 31 February 2027').fields.followUpDate.state).toBe('invalid');
    expect(parse('follow-up 2026-11-26').fields.followUpDate.state).toBe('invalid');
  });

  it('checks independently selected irregular Hindi values and calendar-year round trips', () => {
    for (const [text, number] of [['उनतालीस', 39], ['सड़सठ', 67], ['अठहत्तर', 78], ['तिरानवे', 93]] as const) {
      expect(parseNumber(text)).toEqual({ status: 'parsed', value: number });
    }
    expect(parseNumber(numberToHindiWords(2026))).toEqual({ status: 'parsed', value: 2026 });
  });
});

describe('Independent confirmation and direct-finalization boundary review', () => {
  it('confirms a reordered unseen-script record but never changes status to saved', () => {
    const result = validateForFinalization(ready());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.candidate.visit.status).toBe('working');
  });

  it('rejects every truthy nonboolean acknowledgment at the direct domain boundary', () => {
    for (const field of ['identity', 'record', 'optional', 'notes'] as const) {
      const input = { identity: true, record: true, optional: true, notes: true, [field]: 'yes' } as unknown as FinalReviewInput;
      expect(validateForFinalization(acknowledgeFinalReview(confirmed(), input, fixedClock)).ok).toBe(false);
    }
  });

  it('freezes nested values and detects a cloned value edited without changing its version', () => {
    const state = ready();
    expect(Object.isFrozen(state.visit.bp.value)).toBe(true);
    expect(Object.isFrozen(state.visit.bp.evidence)).toBe(true);
    const changed = structuredClone(state);
    changed.visit.bp.value!.diastolic = 100;
    expect(getSaveEligibility(changed).eligible).toBe(false);
  });

  it('rejects sparse or non-string evidence metadata at confirmation and finalization boundaries', () => {
    for (const evidence of [new Array<string>(1), [42] as unknown as string[]]) {
      const before = applyParse(initializeEngine(draft, 'qa-session'), completeText);
      const edited = replaceFieldCandidate(before, 'bp', { ...before.visit.bp, evidence });
      expect(beginConfirmation(edited, 'bp').activePrompt).toBeNull();
      expect(getSaveEligibility(edited).reasons).toContainEqual(expect.objectContaining({ code: 'REQUIRED_FIELD_INVALID', field: 'bp' }));
    }
  });

  it('rejects a confirmation response scoped to another patient or session', () => {
    const state = beginConfirmation(applyParse(initializeEngine(draft, 'qa-session'), completeText), 'bp');
    const prompt = state.activePrompt!;
    for (const patch of [{ beneficiaryId: 'P05' }, { sessionId: 'old-session' }, { version: prompt.version + 1 }]) {
      const result = respondToConfirmation(state, { ...prompt, ...patch, response: 'haan' }, fixedClock);
      expect(result.outcome).toBe('ignored');
      expect(result.state.visit.bp.state).toBe('needs_confirmation');
    }
  });

  it('requires a fresh final acknowledgment after notes/transcript changes', () => {
    const state = ready();
    const clone = structuredClone(state);
    clone.visit.notes += ' Additional number 37';
    expect(getSaveEligibility(clone).reasons.some(({ code }) => code === 'FINAL_ACK_STALE')).toBe(true);
  });

  it('does not accept fabricated confirmed flags without genuine current receipts', () => {
    const clone = structuredClone(applyParse(initializeEngine(draft, 'qa-session'), completeText));
    for (const field of REQUIRED_FIELD_ORDER) {
      clone.visit[field].state = 'confirmed';
      clone.visit[field].confirmedVersion = clone.visit[field].version;
      clone.visit[field].confirmedAt = fixedClock().toISOString();
    }
    const acknowledged = acknowledgeFinalReview(clone, { identity: true, record: true, optional: true, notes: true }, fixedClock);
    expect(validateForFinalization(acknowledged).ok).toBe(false);
    expect(getSaveEligibility(acknowledged).reasons.some(({ code }) => code === 'CONFIRMATION_MISMATCH')).toBe(true);
  });

  it('rejects edited invalid values through direct calls without coercion or clamping', () => {
    for (const value of [
      { systolic: Number.NaN, diastolic: 90 }, { systolic: Infinity, diastolic: 90 },
      { systolic: 130, diastolic: 39 }, { systolic: 251, diastolic: 90 },
      { systolic: 130, diastolic: 130 }, { systolic: 90, diastolic: 130 },
      { systolic: 130.5, diastolic: 90 },
    ]) {
      const state = ready();
      const changed = replaceFieldCandidate(state, 'bp', { ...state.visit.bp, value });
      const acknowledged = acknowledgeFinalReview(changed, { identity: true, record: true, optional: true, notes: true }, fixedClock);
      expect(validateForFinalization(acknowledged).ok).toBe(false);
      expect(changed.visit.bp.state).toBe('invalid');
      expect(changed.visit.bp.value).toEqual(value);
    }
  });

  it('keeps unknown optional facts null while requiring their final acknowledgment', () => {
    let state = applyParse(initializeEngine(draft, 'qa-session'), 'BP 128/82; 6 mahine; follow-up 2026-12-05');
    for (const field of REQUIRED_FIELD_ORDER) {
      state = beginConfirmation(state, field);
      state = respondToConfirmation(state, { ...state.activePrompt!, response: 'yes' }, fixedClock).state;
    }
    expect(state.visit.symptoms.value).toBeNull();
    expect(state.visit.medicinesGiven.value).toBeNull();
    expect(validateForFinalization(acknowledgeFinalReview(state, { identity: true, record: true, optional: false, notes: true }, fixedClock)).ok).toBe(false);
    const acknowledged = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, fixedClock);
    expect(validateForFinalization(acknowledged).ok).toBe(true);
    expect(acknowledged.visit.symptoms).toMatchObject({ value: null, state: 'missing' });
  });

  it('rejects sparse optional-value arrays instead of treating holes as reported facts', () => {
    const sparse = new Array<string>(1);
    expect(validateOptionalList('symptoms', sparse).valid).toBe(false);
    const state = ready();
    const edited = replaceFieldCandidate(state, 'symptoms', { ...state.visit.symptoms, value: sparse });
    const acknowledged = acknowledgeFinalReview(edited, { identity: true, record: true, optional: true, notes: true }, fixedClock);
    expect(validateForFinalization(acknowledged).ok).toBe(false);
  });

  it('confirms present candidates before asking for a missing higher-priority field', () => {
    const state = applyParse(initializeEngine(draft, 'qa-session'), '7 mahine, 7 din baad');
    expect(getNextRequiredField(state)).toEqual({ field: 'monthsPregnant', action: 'confirm' });
  });

  // Phase 2 correction: cross-concept mixes ("सिर दर्द नहीं है … bleeding hai") now resolve per
  // concept. The safety property under test is unchanged: a contradictory finding for the SAME
  // concept cannot be pushed through by a final acknowledgment.
  it('does not accept contradictory symptom facts through a final acknowledgment', () => {
    let state = applyParse(initializeEngine(draft, 'qa-session'), `${completeText} sir dard hai`);
    for (const field of REQUIRED_FIELD_ORDER) {
      state = beginConfirmation(state, field);
      state = respondToConfirmation(state, { ...state.activePrompt!, response: 'haan' }, fixedClock).state;
    }
    expect(state.visit.symptoms.state).toBe('ambiguous');
    expect(validateForFinalization(acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, fixedClock)).ok).toBe(false);
  });
});

function savedRecord(id: string): Visit {
  return {
    ...structuredClone(ready().visit), id, status: 'saved', savedAt: '2026-11-27T04:30:10.000Z',
    syncStatus: 'synced', syncedAt: '2026-11-27T04:30:20.000Z',
    verificationStatus: 'verified', verifiedAt: '2026-11-27T04:30:30.000Z', verifiedRevision: 1,
  };
}

describe('Independent review-rule and claim-integrity review', () => {
  it('uses the OR threshold, rejects invalid readings, and keeps negated symptoms out of combination flags', () => {
    const visit = applyParse(initializeEngine(draft, 'qa-session'), 'BP 139/90, sir dard nahi hai').visit;
    expect(evaluateProvisionalReview(visit).flags.map(({ code }) => code)).toEqual(['BP_REVIEW']);
    const invalid = applyParse(initializeEngine(draft, 'qa-session'), 'BP 13/90').visit;
    expect(evaluateProvisionalReview(invalid).flags).toEqual([]);
    const normal = applyParse(initializeEngine(draft, 'qa-session'), 'BP 129/89').visit;
    expect(evaluateProvisionalReview(normal).flags).toEqual([]);
  });

  it('requires real nonempty original evidence before generating provisional flags', () => {
    const visit = applyParse(initializeEngine(draft, 'qa-session'), 'BP 139/90').visit;
    const withoutEvidence = { ...visit, bp: { ...visit.bp, evidence: new Array<string>(1) } };
    expect(evaluateProvisionalReview(withoutEvidence).flags).toEqual([]);
  });

  it('does not evaluate notes as clinical evidence and returns all actual positive reasons', () => {
    const state = applyParse(initializeEngine(draft, 'qa-session'), 'BP 150/100, bleeding hai, sir dard');
    const result = evaluateProvisionalReview(state.visit);
    expect(result.flags.map(({ code }) => code)).toEqual(['BP_REVIEW', 'BLEEDING_REVIEW', 'BP_WITH_SYMPTOMS']);
    expect(result.flags.find(({ code }) => code === 'BP_WITH_SYMPTOMS')!.evidence.join(' ')).toContain('BP 150/100');
    const onlyNotes = { ...draft, notes: 'bleeding headache BP 150/100' };
    expect(evaluateProvisionalReview(onlyNotes).flags).toEqual([]);
  });

  it('allows configured thresholds with stable codes and rejects a tampered final candidate', () => {
    const visit = applyParse(initializeEngine(draft, 'qa-session'), 'BP 128/84').visit;
    const result = evaluateProvisionalReview(visit, { version: 'qa-custom', systolicThreshold: 125, diastolicThreshold: 85 });
    expect(result).toMatchObject({ mode: 'provisional', ruleVersion: 'qa-custom' });
    expect(result.flags.map(({ code }) => code)).toEqual(['BP_REVIEW']);
    const final = validateForFinalization(ready());
    expect(final.ok).toBe(true);
    if (!final.ok) throw new Error('Expected a validated candidate');
    expect(evaluateFinalReview(final.candidate).mode).toBe('final');
    const changed = structuredClone(final.candidate);
    changed.visit.bp.value!.systolic = 150;
    expect(() => evaluateFinalReview(changed)).toThrow(TypeError);
  });

  it('counts progressed/repeated saved representations once and never counts a working draft', () => {
    const record = savedRecord('qa-claim-1');
    const queued: Visit = { ...record, syncStatus: 'queued', syncedAt: null, verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null };
    const summary = selectMonthlyClaims([record, structuredClone(record), queued, draft], '2026-11');
    expect(summary.totals).toEqual({ recorded: 1, localQueued: 0, syncedPending: 0, verified: 1, claimReady: 1, amount: null });
    expect(summary.byStage[3].recorded).toBe(1);
    expect(selectMonthlyClaims([queued, record], '2026-11')).toEqual(selectMonthlyClaims([record, queued], '2026-11'));
  });

  it('never promotes wrong-revision, pre-sync or absent verification into claim-ready', () => {
    const base = savedRecord('qa-invalid-verification');
    for (const patch of [
      { verifiedRevision: 2 }, { verifiedAt: null }, { verifiedAt: '2026-11-27T04:30:19.000Z' },
      { verificationStatus: 'pending' as const },
    ]) {
      const summary = selectMonthlyClaims([{ ...base, ...patch }], '2026-11');
      expect(summary.totals.claimReady).toBe(0);
      expect(summary.totals.syncedPending).toBe(1);
    }
  });

  it('rejects conflicting identities/values and unconfirmed saved representations instead of inflating counts', () => {
    const base = savedRecord('qa-conflict');
    const otherPatient = { ...base, beneficiaryId: 'P05', ancStage: 2 as const };
    expect(selectMonthlyClaims([base, otherPatient], '2026-11').totals.recorded).toBe(0);
    const unconfirmed = structuredClone(base);
    unconfirmed.bp.confirmedVersion = null;
    expect(selectMonthlyClaims([unconfirmed], '2026-11').totals.claimReady).toBe(0);
  });

  it('filters by IST date-only month, exposes all stage rows and leaves all amounts blank', () => {
    const record = savedRecord('qa-month');
    expect(selectMonthlyClaims([record], '2026-12').totals.recorded).toBe(0);
    const summary = selectMonthlyClaims([record], '2026-11');
    expect(Object.keys(summary.byStage)).toEqual(['1', '2', '3', '4']);
    expect(Object.values(summary.byStage).every(({ amount }) => amount === null)).toBe(true);
    expect(() => selectMonthlyClaims([record], '2026-13')).toThrow(RangeError);
  });

  it('does not treat sparse evidence arrays as valid explicit confirmation for claim-ready', () => {
    const record = savedRecord('qa-sparse-evidence');
    record.bp.evidence = new Array<string>(1);
    const summary = selectMonthlyClaims([record], '2026-11');
    expect(summary.totals.claimReady).toBe(0);
    expect(summary.excludedVisitIds).toContain(record.id);
  });
});
