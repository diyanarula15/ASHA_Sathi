import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview,
  applyParseResult,
  beginConfirmation,
  beginParseRequest,
  getOptionalClarifications,
  getRecordStatusSummary,
  getSaveEligibility,
  initializeEngine,
  isFinalReviewEligible,
  replaceFieldCandidate,
  resolveOptionalFinding,
  respondToConfirmation,
  tryApplyParseResult,
  type EngineState,
  type FinalReviewInput,
  type OptionalFindingResolutionRequest,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER, type FindingResolution, type OptionalField, type ParseResult } from '../../src/domain/engineContracts';
import { processTranscript } from '../../src/domain/process';
import { evaluateProvisionalReview } from '../../src/domain/rules';
import type { FieldState, FindingContext, FindingStatus, Field, ReportedFinding } from '../../src/domain/types';
import { validateOptionalFindings } from '../../src/domain/validation';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

function initial(): EngineState {
  const beneficiary = createBeneficiaries(fixedClock).find(({ id }) => id === 'P01')!;
  return initializeEngine(createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'x' }), 'session-1');
}

function candidate<T>(value: T, evidence: string): Field<T> {
  return { value, state: 'needs_confirmation', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: null, confirmedAt: null };
}

function finding(concept: string, status: FindingStatus, context: FindingContext, evidence: string): ReportedFinding {
  return { concept, status, context, evidence: [evidence] };
}

function optionalField(
  findings: ReportedFinding[],
  value: string[] | null,
  state: FieldState = 'needs_confirmation',
  evidence: string[] = ['original optional text'],
): Field<string[]> {
  return { value, state, source: 'typed', evidence, findings, version: 1, confirmedVersion: null, confirmedAt: null };
}

function populated(): EngineState {
  let state = initial();
  state = replaceFieldCandidate(state, 'bp', candidate({ systolic: 130, diastolic: 90 }, 'BP 130 by 90'));
  state = replaceFieldCandidate(state, 'monthsPregnant', candidate(7, 'saat mahine'));
  return replaceFieldCandidate(state, 'followUpDate', candidate('2026-12-04', 'ek hafte baad'));
}

function confirmAllRequired(state: EngineState): EngineState {
  return REQUIRED_FIELD_ORDER.reduce((current, field) => {
    const prompted = beginConfirmation(current, field);
    const response = respondToConfirmation(prompted, { ...prompted.activePrompt!, response: 'haan' }, fixedClock);
    expect(response.outcome).toBe('confirmed');
    return response.state;
  }, state);
}

const allAcknowledgments: FinalReviewInput = { identity: true, record: true, optional: true, notes: true };

function ready(state: EngineState): EngineState {
  return acknowledgeFinalReview(confirmAllRequired(state), allAcknowledgments, fixedClock);
}

function saveCodes(state: EngineState): string[] {
  return getSaveEligibility(state).reasons.map(({ code }) => code);
}

function flagCodes(state: EngineState): string[] {
  return evaluateProvisionalReview(state.visit).flags.map(({ code }) => code);
}

function withBP(systolic: number, diastolic: number, base = initial()): EngineState {
  return replaceFieldCandidate(base, 'bp', candidate({ systolic, diastolic }, `BP ${systolic} by ${diastolic}`));
}

/** Symptoms with bleeding ambiguous and swelling present: value ['swelling']. */
function ambiguousBleeding(base = populated()): EngineState {
  return replaceFieldCandidate(base, 'symptoms', optionalField([
    finding('bleeding', 'ambiguous', 'uncertain', 'bleeding ho sakta hai'),
    finding('swelling', 'present', 'reported', 'soojan hai'),
  ], ['swelling'], 'ambiguous', ['bleeding ho sakta hai', 'soojan hai']));
}

function resolution(state: EngineState, change: Partial<OptionalFindingResolutionRequest> = {}): OptionalFindingResolutionRequest {
  return {
    draftId: state.visit.id,
    beneficiaryId: state.visit.beneficiaryId,
    sessionId: state.sessionId,
    field: 'symptoms',
    fieldVersion: state.visit.symptoms.version,
    concept: 'bleeding',
    resolution: 'present',
    source: 'typed',
    evidence: 'haan, bleeding hai',
    ...change,
  };
}

describe('validateOptionalFindings — per-concept contract', () => {
  it('accepts consistent findings whose value is the present concepts in order', () => {
    const findings = [finding('bleeding', 'absent', 'negated', 'bleeding nahi hai'), finding('swelling', 'present', 'reported', 'soojan hai')];
    expect(validateOptionalFindings('symptoms', ['swelling'], findings)).toEqual({ valid: true, errors: [] });
    expect(validateOptionalFindings('symptoms', [], [finding('fever', 'absent', 'negated', 'bukhar nahi')])).toEqual({ valid: true, errors: [] });
    expect(validateOptionalFindings('symptoms', null, [finding('headache', 'not_reported', 'conditional', 'sir dard ho to')]).valid).toBe(true);
    expect(validateOptionalFindings('medicinesGiven', ['IFA'], [
      finding('IFA', 'present', 'reported', 'IFA diya'), finding('TT', 'absent', 'negated', 'TT nahi diya'),
    ]).valid).toBe(true);
  });

  it('accepts the general-absence sentinel only for its own field and only with absent or ambiguous status', () => {
    expect(validateOptionalFindings('symptoms', [], [finding('all_symptoms_absent', 'absent', 'negated', 'koi lakshan nahi')]).valid).toBe(true);
    expect(validateOptionalFindings('medicinesGiven', [], [finding('all_medicines_absent', 'absent', 'negated', 'koi dawa nahi')]).valid).toBe(true);
    expect(validateOptionalFindings('symptoms', null, [finding('all_symptoms_absent', 'ambiguous', 'uncertain', 'shayad koi lakshan nahi')]).valid).toBe(true);
    expect(validateOptionalFindings('symptoms', [], [finding('all_symptoms_absent', 'present', 'reported', 'x')]).valid).toBe(false);
    expect(validateOptionalFindings('symptoms', [], [finding('all_medicines_absent', 'absent', 'negated', 'x')]).valid).toBe(false);
    expect(validateOptionalFindings('medicinesGiven', [], [finding('all_symptoms_absent', 'absent', 'negated', 'x')]).valid).toBe(false);
  });

  it('a sentinel never appears in the value, and a sentinel-only field is a valid explicit absence', () => {
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([finding('all_symptoms_absent', 'absent', 'negated', 'koi lakshan nahi')], []));
    expect(state.visit.symptoms).toMatchObject({ value: [], state: 'needs_confirmation' });
  });

  it.each([
    ['findings is not an array', 'symptoms', ['swelling'], { concept: 'swelling' }],
    ['unknown symptom concept', 'symptoms', null, [finding('diagnosis', 'present', 'reported', 'x')]],
    ['medicine concept on symptoms', 'symptoms', ['IFA'], [finding('IFA', 'present', 'reported', 'IFA diya')]],
    ['symptom concept on medicines', 'medicinesGiven', ['swelling'], [finding('swelling', 'present', 'reported', 'soojan hai')]],
    ['unknown status', 'symptoms', ['swelling'], [{ ...finding('swelling', 'present', 'reported', 'x'), status: 'maybe' }]],
    ['unknown context', 'symptoms', ['swelling'], [{ ...finding('swelling', 'present', 'reported', 'x'), context: 'guess' }]],
    ['empty evidence list', 'symptoms', ['swelling'], [{ ...finding('swelling', 'present', 'reported', 'x'), evidence: [] }]],
    ['blank evidence text', 'symptoms', ['swelling'], [{ ...finding('swelling', 'present', 'reported', 'x'), evidence: ['   '] }]],
    ['duplicate concept', 'symptoms', ['swelling'], [finding('swelling', 'present', 'reported', 'x'), finding('swelling', 'absent', 'negated', 'y')]],
    ['value lacks a present concept', 'symptoms', [], [finding('swelling', 'present', 'reported', 'x')]],
    ['value has an extra concept', 'symptoms', ['swelling', 'headache'], [finding('swelling', 'present', 'reported', 'x')]],
    ['value order differs from findings', 'symptoms', ['headache', 'swelling'], [
      finding('swelling', 'present', 'reported', 'x'), finding('headache', 'present', 'reported', 'y'),
    ]],
  ] as const)('rejects: %s', (_label, field, value, findings) => {
    expect(validateOptionalFindings(field, value, findings).valid).toBe(false);
  });
});

describe('candidate findings derive state and value (never the claimed state)', () => {
  it('mixed present/absent findings → needs_confirmation with value equal to present concepts', () => {
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('bleeding', 'absent', 'negated', 'Bleeding nahi hai'),
      finding('swelling', 'present', 'reported', 'soojan hai'),
    ], ['swelling']));
    expect(state.visit.symptoms).toMatchObject({ value: ['swelling'], state: 'needs_confirmation', version: 1, confirmedVersion: null });
    expect(state.visit.symptoms.findings).toHaveLength(2);
    expect(saveCodes(ready(state)).filter((code) => code.startsWith('OPTIONAL'))).toEqual([]);
  });

  it('a claimed confirmed state is ignored; the field is re-derived from findings', () => {
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('swelling', 'present', 'reported', 'soojan hai'),
    ], ['swelling'], 'confirmed'));
    expect(state.visit.symptoms.state).toBe('needs_confirmation');
    expect(state.visit.symptoms.confirmedVersion).toBeNull();
  });

  it('contradictory mentions of one concept → ambiguous, and the save is blocked as unresolved', () => {
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('bleeding', 'ambiguous', 'contradictory', 'bleeding hai; bleeding nahi hai'),
    ], null, 'ambiguous'));
    expect(state.visit.symptoms).toMatchObject({ value: null, state: 'ambiguous' });
    const eligibility = getSaveEligibility(ready(state));
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasons).toContainEqual(expect.objectContaining({ code: 'OPTIONAL_FIELD_UNRESOLVED', field: 'symptoms' }));
  });

  it('all not_reported findings → missing with value null, but findings and evidence are kept and never block save', () => {
    const findings = [finding('headache', 'not_reported', 'conditional', 'sir dard ho to batana')];
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField(findings, null, 'missing', ['sir dard ho to batana']));
    expect(state.visit.symptoms).toMatchObject({ value: null, state: 'missing', evidence: ['sir dard ho to batana'] });
    expect(state.visit.symptoms.findings).toEqual(findings);
    // populated() carries BP 130/90, which is itself a BP review; the symptom must add no flag.
    expect(flagCodes(state)).toEqual(['BP_REVIEW']);
    expect(getSaveEligibility(ready(state)).reasons.filter(({ field }) => field === 'symptoms')).toEqual([]);
    expect(getSaveEligibility(ready(state)).eligible).toBe(true);
  });

  it('value that does not match the findings → invalid, the save is blocked, and findings are kept', () => {
    const findings = [finding('swelling', 'present', 'reported', 'soojan hai')];
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField(findings, ['headache']));
    expect(state.visit.symptoms).toMatchObject({ state: 'invalid', value: ['headache'] });
    expect(state.visit.symptoms.findings).toEqual(findings);
    expect(saveCodes(ready(state))).toContain('OPTIONAL_FIELD_INVALID');
  });

  it('a findings-bearing field with a malformed finding is invalid and blocks save', () => {
    const bad = { concept: 'swelling', status: 'maybe', context: 'reported', evidence: ['soojan'] } as unknown as ReportedFinding;
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([bad], null, 'missing'));
    expect(state.visit.symptoms.state).toBe('invalid');
    expect(saveCodes(ready(state))).toContain('OPTIONAL_FIELD_INVALID');
  });

  it('fieldValueKey includes findings: a change in findings alone is a field change for full parse results', () => {
    const base = replaceFieldCandidate(populated(), 'symptoms', optionalField([finding('swelling', 'present', 'reported', 'soojan hai')], ['swelling']));
    const begun = beginParseRequest(base);
    const parsedWith = (context: FindingContext) => ({
      origin: begun.origin,
      fields: {
        bp: base.visit.bp, monthsPregnant: base.visit.monthsPregnant, followUpDate: base.visit.followUpDate,
        medicinesGiven: base.visit.medicinesGiven,
        symptoms: optionalField([finding('swelling', 'present', context, 'soojan hai')], ['swelling']),
      },
      transcript: 'soojan hai', source: 'typed', notes: '', evidenceSpans: [], ambiguities: [],
    }) as unknown as ParseResult;
    const same = tryApplyParseResult(begun.state, parsedWith('reported'));
    expect(same.state.visit.symptoms.version).toBe(1);
    const changed = tryApplyParseResult(begun.state, parsedWith('clarified'));
    expect(changed.outcome).toBe('applied');
    expect(changed.state.visit.symptoms.version).toBe(2);
    expect(applyParseResult(begun.state, parsedWith('clarified')).visit.symptoms.findings?.[0]?.context).toBe('clarified');
  });
});

describe('save gate for optional findings', () => {
  it('an acknowledged optional field with valid findings can be saved', () => {
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('bleeding', 'absent', 'negated', 'bleeding nahi hai'),
      finding('swelling', 'present', 'reported', 'soojan hai'),
    ], ['swelling']));
    expect(getSaveEligibility(ready(state)).eligible).toBe(true);
  });

  it('a findings-bearing field that fails validation blocks save even when its state is missing', () => {
    const forged = replaceFieldCandidate(populated(), 'symptoms', optionalField([], null, 'missing'));
    const broken = { ...forged, visit: { ...forged.visit, symptoms: { ...forged.visit.symptoms, findings: [finding('swelling', 'present', 'reported', 'x')] } } };
    expect(saveCodes(ready(broken))).toContain('OPTIONAL_FIELD_INVALID');
  });
});

describe('review flags come only from present findings', () => {
  it('BP 150/100 with headache present → BP_REVIEW and BP_WITH_SYMPTOMS', () => {
    const state = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField([finding('headache', 'present', 'reported', 'sir dard hai')], ['headache']));
    expect(flagCodes(state)).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
  });

  it.each([
    ['absent', finding('headache', 'absent', 'negated', 'sir dard nahi hai'), []],
    ['not_reported', finding('headache', 'not_reported', 'conditional', 'sir dard ho to'), null],
    ['ambiguous', finding('headache', 'ambiguous', 'uncertain', 'sir dard shayad'), null],
    ['unresolved', finding('headache', 'unresolved', 'acknowledged_unknown', 'sir dard pata nahi'), null],
  ] as const)('headache %s never produces BP_WITH_SYMPTOMS', (_label, item, value) => {
    const state = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField([item], value as string[] | null,
      value === null ? 'missing' : 'needs_confirmation'));
    expect(flagCodes(state)).toEqual(['BP_REVIEW']);
  });

  it('present bleeding → BLEEDING_REVIEW; ambiguous bleeding → no flag', () => {
    const present = replaceFieldCandidate(populated(), 'symptoms', optionalField([finding('bleeding', 'present', 'reported', 'khoon aaya')], ['bleeding']));
    // populated() carries BP 130/90, which is itself a BP review.
    expect(flagCodes(present)).toEqual(['BP_REVIEW', 'BLEEDING_REVIEW']);
    expect(present.visit.symptoms.evidence).toEqual(['original optional text']);
    const ambiguous = replaceFieldCandidate(populated(), 'symptoms', optionalField([finding('bleeding', 'ambiguous', 'uncertain', 'bleeding shayad')], null, 'ambiguous'));
    expect(flagCodes(ambiguous)).toEqual(['BP_REVIEW']);
  });

  it('an ambiguous field that also has a present headache still shows BP_WITH_SYMPTOMS, citing only the headache evidence', () => {
    const state = replaceFieldCandidate(withBP(150, 100), 'symptoms', optionalField([
      finding('bleeding', 'ambiguous', 'uncertain', 'bleeding shayad'),
      finding('headache', 'present', 'reported', 'sir dard hai'),
    ], ['headache'], 'ambiguous'));
    const flags = evaluateProvisionalReview(state.visit).flags;
    expect(flags.map(({ code }) => code)).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
    expect(flags[1]!.evidence).toEqual(['BP 150 by 100', 'sir dard hai']);
  });

  it('a legacy ambiguous optional candidate without findings still never flags', () => {
    const legacy = withBP(150, 100);
    const visit = { ...legacy.visit, symptoms: { value: ['bleeding', 'headache'], state: 'ambiguous' as const, source: 'typed' as const, evidence: ['bleeding nahi hai; sir dard hai'], version: 1, confirmedVersion: null, confirmedAt: null } };
    expect(evaluateProvisionalReview(visit).flags.map(({ code }) => code)).toEqual(['BP_REVIEW']);
  });
});

describe('resolveOptionalFinding', () => {
  it('present: the finding becomes present, field version increments, final acknowledgment is cleared', () => {
    const acked = acknowledgeFinalReview(confirmAllRequired(ambiguousBleeding()), allAcknowledgments, fixedClock);
    expect(acked.acknowledgement).not.toBeNull();
    const outcome = resolveOptionalFinding(acked, resolution(acked));
    expect(outcome.outcome).toBe('applied');
    const { symptoms } = outcome.state.visit;
    expect(symptoms.version).toBe(2);
    expect(symptoms.state).toBe('needs_confirmation');
    expect(symptoms.value).toEqual(['bleeding', 'swelling']);
    expect(symptoms.findings?.[0]).toEqual({ concept: 'bleeding', status: 'present', context: 'clarified', evidence: ['bleeding ho sakta hai', 'haan, bleeding hai'] });
    expect(symptoms.evidence).toEqual(expect.arrayContaining(['haan, bleeding hai']));
    expect(outcome.state.acknowledgement).toBeNull();
    expect(saveCodes(outcome.state)).toContain('FINAL_IDENTITY_ACK_REQUIRED');
  });

  it('absent: the finding becomes absent and the value keeps only present concepts', () => {
    const outcome = resolveOptionalFinding(ambiguousBleeding(), resolution(ambiguousBleeding(), { resolution: 'absent', evidence: 'nahi, bleeding nahi hai' }));
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.symptoms).toMatchObject({ value: ['swelling'], state: 'needs_confirmation', version: 2 });
    expect(outcome.state.visit.symptoms.findings?.[0]).toMatchObject({ concept: 'bleeding', status: 'absent', context: 'clarified' });
  });

  it('unresolved: the finding is acknowledged as unknown and never appears in value or flags', () => {
    const base = withBP(150, 100, ambiguousBleeding());
    const outcome = resolveOptionalFinding(base, resolution(base, { resolution: 'unresolved', evidence: 'pata nahi' }));
    expect(outcome.outcome).toBe('applied');
    const { symptoms } = outcome.state.visit;
    expect(symptoms.findings?.[0]).toMatchObject({ concept: 'bleeding', status: 'unresolved', context: 'acknowledged_unknown' });
    expect(symptoms.value).toEqual(['swelling']);
    expect(symptoms.value).not.toContain('bleeding');
    expect(flagCodes(outcome.state)).toEqual(['BP_REVIEW']);
  });

  it('unresolved as the only finding: state missing, not blocking save', () => {
    const base = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('bleeding', 'ambiguous', 'uncertain', 'bleeding shayad'),
    ], null, 'ambiguous'));
    const outcome = resolveOptionalFinding(base, resolution(base, { resolution: 'unresolved', evidence: 'pata nahi' }));
    expect(outcome.state.visit.symptoms).toMatchObject({ value: null, state: 'missing' });
    expect(getSaveEligibility(ready(outcome.state)).reasons.filter(({ field }) => field === 'symptoms')).toEqual([]);
  });

  it.each([
    ['another draft', { draftId: 'other-draft' }],
    ['another beneficiary', { beneficiaryId: 'P05' }],
    ['another session', { sessionId: 'old-session' }],
    ['stale field version', { fieldVersion: 99 }],
    ['concept with no finding', { concept: 'fever' }],
    ['finding that is not ambiguous', { concept: 'swelling' }],
    ['empty evidence', { evidence: '' }],
    ['whitespace evidence', { evidence: '   ' }],
    ['resolution outside present/absent/unresolved', { resolution: 'ambiguous' as unknown as FindingResolution }],
    ['non-optional field', { field: 'bp' as unknown as OptionalField }],
  ])('rejects %s with the identical state and no mutation', (_label, change) => {
    const state = ambiguousBleeding();
    const snapshot = structuredClone(state);
    const outcome = resolveOptionalFinding(state, resolution(state, change));
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toEqual(expect.any(String));
    expect(outcome.state).toBe(state);
    expect(structuredClone(state)).toEqual(snapshot);
  });
});

describe('clarifications and record status summary', () => {
  it('lists every ambiguous finding across both optional fields', () => {
    let state = ambiguousBleeding();
    state = replaceFieldCandidate(state, 'medicinesGiven', optionalField([
      finding('IFA', 'present', 'reported', 'IFA diya'),
      finding('TT', 'ambiguous', 'alternative', 'IFA ya TT'),
    ], ['IFA'], 'ambiguous', ['IFA ya TT']));
    expect(getOptionalClarifications(state)).toEqual([
      { field: 'symptoms', concept: 'bleeding', context: 'uncertain', evidence: ['bleeding ho sakta hai'] },
      { field: 'medicinesGiven', concept: 'TT', context: 'alternative', evidence: ['IFA ya TT'] },
    ]);
    expect(getOptionalClarifications(initial())).toEqual([]);
  });

  it('partitions required fields and reports confirmed optional findings', () => {
    expect(getRecordStatusSummary(initial())).toMatchObject({
      missingRequired: ['bp', 'monthsPregnant', 'followUpDate'], invalidRequired: [], ambiguousRequired: [],
      unconfirmedRequired: [], confirmedOptional: [], optionalClarifications: [],
    });
    const invalidBP = replaceFieldCandidate(populated(), 'bp', candidate({ systolic: 13, diastolic: 90 }, 'BP 13 by 90'));
    expect(getRecordStatusSummary(invalidBP)).toMatchObject({ invalidRequired: ['bp'], unconfirmedRequired: ['monthsPregnant', 'followUpDate'] });
    expect(getRecordStatusSummary(populated()).unconfirmedRequired).toEqual(['bp', 'monthsPregnant', 'followUpDate']);
    const ambiguous = ambiguousBleeding();
    expect(getRecordStatusSummary(ambiguous).optionalClarifications).toHaveLength(1);
    const confirmed = acknowledgeFinalReview(confirmAllRequired(replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('swelling', 'present', 'reported', 'soojan hai'),
    ], ['swelling']))), allAcknowledgments, fixedClock);
    expect(getRecordStatusSummary(confirmed).confirmedOptional).toEqual([
      { field: 'symptoms', findings: [finding('swelling', 'present', 'reported', 'soojan hai')] },
    ]);
  });
});

describe('rehydrated optional state is re-derived from findings (D9)', () => {
  it('rehydrated: an ambiguous finding stored as confirmed is not save-eligible; derived ambiguity wins', () => {
    const ambiguous = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('bleeding', 'ambiguous', 'uncertain', 'bleeding shayad'),
      finding('swelling', 'present', 'reported', 'soojan hai'),
    ], ['swelling'], 'ambiguous'));
    const stored: EngineState = {
      ...ambiguous,
      visit: {
        ...ambiguous.visit,
        symptoms: { ...ambiguous.visit.symptoms, state: 'confirmed', confirmedVersion: ambiguous.visit.symptoms.version, confirmedAt: fixedClock().toISOString() },
      },
    };
    const acked = acknowledgeFinalReview(confirmAllRequired(stored), allAcknowledgments, fixedClock);
    expect(saveCodes(acked)).toContain('OPTIONAL_FIELD_UNRESOLVED');
    expect(getSaveEligibility(acked).eligible).toBe(false);
    expect(isFinalReviewEligible(acked)).toBe(false);
  });

  it('rehydrated: a stored state that disagrees with the derived state is invalid and acknowledgment never confirms it', () => {
    const base = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('headache', 'not_reported', 'conditional', 'sir dard ho to'),
    ], null, 'missing'));
    const lying: EngineState = {
      ...base,
      visit: { ...base.visit, symptoms: { ...base.visit.symptoms, state: 'needs_confirmation' } },
    };
    const acked = acknowledgeFinalReview(confirmAllRequired(lying), allAcknowledgments, fixedClock);
    expect(acked.visit.symptoms.state).toBe('needs_confirmation');
    expect(acked.visit.symptoms.confirmedAt).toBeNull();
    expect(saveCodes(acked)).toContain('OPTIONAL_FIELD_INVALID');
    expect(getRecordStatusSummary(lying).invalidOptional).toEqual(['symptoms']);
  });

  it('a correctly derived mixed field is still confirmable and listed as confirmed optional', () => {
    const state = replaceFieldCandidate(populated(), 'symptoms', optionalField([
      finding('bleeding', 'absent', 'negated', 'bleeding nahi hai'),
      finding('swelling', 'present', 'reported', 'soojan hai'),
    ], ['swelling']));
    const acked = acknowledgeFinalReview(confirmAllRequired(state), allAcknowledgments, fixedClock);
    expect(acked.visit.symptoms.state).toBe('confirmed');
    expect(getSaveEligibility(acked).eligible).toBe(true);
    expect(getRecordStatusSummary(acked).invalidOptional).toEqual([]);
    expect(getRecordStatusSummary(acked).confirmedOptional).toHaveLength(1);
  });
});

describe('general-absence sentinel and pre-commit validation (D10)', () => {
  const sentinelAmbiguous = () => replaceFieldCandidate(populated(), 'symptoms', optionalField(
    [finding('all_symptoms_absent', 'ambiguous', 'uncertain', 'shayad koi lakshan nahi')], null, 'ambiguous',
  ));

  it('sentinel: resolving the general-absence sentinel to present is rejected with the identical state', () => {
    const state = sentinelAmbiguous();
    const snapshot = structuredClone(state);
    const outcome = resolveOptionalFinding(state, resolution(state, { concept: 'all_symptoms_absent', resolution: 'present' }));
    expect(outcome.outcome).toBe('rejected');
    expect(outcome.reason).toBe('RESOLUTION_INVALID');
    expect(outcome.state).toBe(state);
    expect(structuredClone(state)).toEqual(snapshot);
  });

  it('sentinel: resolving the sentinel to absent is applied with an empty value', () => {
    const state = sentinelAmbiguous();
    const outcome = resolveOptionalFinding(state, resolution(state, { concept: 'all_symptoms_absent', resolution: 'absent', evidence: 'koi lakshan nahi' }));
    expect(outcome.outcome).toBe('applied');
    expect(outcome.state.visit.symptoms).toMatchObject({ value: [], state: 'needs_confirmation', version: 2 });
  });

  // Lead decision: a contested general-absence claim may be acknowledged as unknown.
  it('sentinel: resolving to unresolved is applied, never affirmative, and adds no concept to value', () => {
    const state = sentinelAmbiguous();
    const outcome = resolveOptionalFinding(state, resolution(state, { concept: 'all_symptoms_absent', resolution: 'unresolved', evidence: 'pata nahi' }));
    expect(outcome.outcome).toBe('applied');
    const sentinel = outcome.state.visit.symptoms.findings?.find(({ concept }) => concept === 'all_symptoms_absent');
    expect(sentinel?.status).toBe('unresolved');
    expect(outcome.state.visit.symptoms.value ?? []).not.toContain('all_symptoms_absent');
  });
});

describe('end-to-end with parser', () => {
  const parsed = (transcript: string) => processTranscript(initial(), transcript, 'typed');
  const concept = (list: ReportedFinding[] | undefined, name: string) => list?.find((item) => item.concept === name)?.status;

  it('"Bleeding nahi hai, lekin soojan hai" → bleeding absent, swelling present', () => {
    const result = parsed('Bleeding nahi hai, lekin soojan hai');
    expect(result.outcome).toBe('applied');
    expect(concept(result.state.visit.symptoms.findings, 'bleeding')).toBe('absent');
    expect(concept(result.state.visit.symptoms.findings, 'swelling')).toBe('present');
    expect(result.state.visit.symptoms.value).toEqual(['swelling']);
  });

  it('"Sir dard hai, bleeding nahi hai" → headache present, bleeding absent', () => {
    const result = parsed('Sir dard hai, bleeding nahi hai');
    expect(result.outcome).toBe('applied');
    expect(concept(result.state.visit.symptoms.findings, 'headache')).toBe('present');
    expect(concept(result.state.visit.symptoms.findings, 'bleeding')).toBe('absent');
  });

  it('"Soojan nahi hai, sir dard nahi hai" → swelling and headache both absent', () => {
    const result = parsed('Soojan nahi hai, sir dard nahi hai');
    expect(result.outcome).toBe('applied');
    expect(concept(result.state.visit.symptoms.findings, 'swelling')).toBe('absent');
    expect(concept(result.state.visit.symptoms.findings, 'headache')).toBe('absent');
    expect(result.state.visit.symptoms.value).toEqual([]);
  });

  it('"Bleeding hai, bleeding nahi hai" → bleeding ambiguous', () => {
    const result = parsed('Bleeding hai, bleeding nahi hai');
    expect(result.outcome).toBe('applied');
    expect(concept(result.state.visit.symptoms.findings, 'bleeding')).toBe('ambiguous');
    expect(result.state.visit.symptoms.state).toBe('ambiguous');
  });

  it('"BP 150/100, sir dard hai, bleeding nahi hai" → exactly BP_REVIEW and BP_WITH_SYMPTOMS', () => {
    const result = parsed('BP 150/100, sir dard hai, bleeding nahi hai');
    expect(result.outcome).toBe('applied');
    expect(evaluateProvisionalReview(result.state.visit).flags.map(({ code }) => code)).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
  });

  it('"BP 130/90" → BP_REVIEW and symptoms value null', () => {
    const result = parsed('BP 130/90');
    expect(result.outcome).toBe('applied');
    expect(evaluateProvisionalReview(result.state.visit).flags.map(({ code }) => code)).toEqual(['BP_REVIEW']);
    expect(result.state.visit.symptoms.value).toBeNull();
  });

  it('"IFA nahi diya, TT diya" → IFA absent, TT present', () => {
    const result = parsed('IFA nahi diya, TT diya');
    expect(result.outcome).toBe('applied');
    expect(concept(result.state.visit.medicinesGiven.findings, 'IFA')).toBe('absent');
    expect(concept(result.state.visit.medicinesGiven.findings, 'TT')).toBe('present');
  });
});
