import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import type { ParseContext } from '../../src/domain/engineContracts';
import { parseVisit } from '../../src/domain/parser/parseVisit';
import { evaluateProvisionalReview } from '../../src/domain/rules';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

const beneficiary = createBeneficiaries(fixedClock)[0]!;
const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'parser-draft-P01' });
const context: ParseContext = { draft, source: 'sample' };
const parse = (text: string, visitDate = '2026-11-27') => parseVisit(text, { ...context, draft: { ...draft, visitDate } });

type OptionalField = ReturnType<typeof parse>['fields']['symptoms'];

/** Status per concept, exactly as merged by the shared findings contract. */
const statusMap = (field: OptionalField): Record<string, string> =>
  Object.fromEntries((field.findings ?? []).map(({ concept, status }) => [concept, status]));

const flagsOf = (text: string): string[] => {
  const result = parse(text);
  return evaluateProvisionalReview({
    ...draft, bp: result.fields.bp, symptoms: result.fields.symptoms, medicinesGiven: result.fields.medicinesGiven,
  }).flags.map(({ code }) => code);
};

describe('phase2 fix: symptom findings per concept', () => {
  it.each([
    ['Bleeding hai', { bleeding: 'present' }],
    ['Bleeding nahi hai', { bleeding: 'absent' }],
    ['Bleeding ke baare mein baat ki', { bleeding: 'not_reported' }],
    ['Bleeding hone par ANM ko batana hai', { bleeding: 'not_reported' }],
    ['Agar bleeding ho toh batana', { bleeding: 'not_reported' }],
    ['Bleeding hai ya nahi', { bleeding: 'ambiguous' }],
    ['Bleeding ho sakti hai', { bleeding: 'ambiguous' }],
    ['Sir dard hai', { headache: 'present' }],
    ['Sir dard hone par batana', { headache: 'not_reported' }],
    ['पैरों में सूजन है', { swelling: 'present' }],
    ['ब्लीडिंग होने पर बताना', { bleeding: 'not_reported' }],
    ['Bleeding nahi hai, lekin soojan hai', { bleeding: 'absent', swelling: 'present' }],
    ['Sir dard hai, bleeding nahi hai', { headache: 'present', bleeding: 'absent' }],
    ['Soojan nahi hai, sir dard nahi hai', { swelling: 'absent', headache: 'absent' }],
    ['Bleeding hai, bleeding nahi hai', { bleeding: 'ambiguous' }],
  ])('per-concept status for "%s"', (text, expected) => {
    expect(statusMap(parse(text).fields.symptoms)).toEqual(expected);
  });

  it('marks contradictory same-concept symptoms ambiguous with null value', () => {
    expect(parse('Bleeding hai, bleeding nahi hai').fields.symptoms).toMatchObject({ state: 'ambiguous', value: null });
  });

  it('keeps absent and present cross-concept facts as needs_confirmation with only present values', () => {
    expect(parse('Bleeding nahi hai, lekin soojan hai').fields.symptoms).toMatchObject({ state: 'needs_confirmation', value: ['swelling'] });
    expect(parse('Sir dard hai, bleeding nahi hai').fields.symptoms).toMatchObject({ state: 'needs_confirmation', value: ['headache'] });
    expect(parse('sir dard nahi hai bleeding hai').fields.symptoms).toMatchObject({ state: 'needs_confirmation', value: ['bleeding'] });
    expect(parse('bleeding nahi hai, sir dard').fields.symptoms).toMatchObject({ state: 'needs_confirmation', value: ['headache'] });
  });

  it('keeps not_reported text out of consumed notes and out of the value', () => {
    const result = parse('Bleeding ke baare mein baat ki');
    expect(result.fields.symptoms).toMatchObject({ value: null, state: 'missing' });
    expect(result.notes).toBe('Bleeding ke baare mein baat ki');
  });

  it('flags only the rule-relevant symptoms (BLEEDING_REVIEW, BP combinations)', () => {
    expect(flagsOf('Bleeding hai')).toEqual(['BLEEDING_REVIEW']);
    expect(flagsOf('Bleeding ke baare mein baat ki')).not.toContain('BLEEDING_REVIEW');
    expect(flagsOf('Bleeding hone par ANM ko batana hai')).toEqual([]);
    expect(flagsOf('BP 150/100, sir dard nahi hai')).toEqual(['BP_REVIEW']);
    expect(flagsOf('BP 150/100, sir dard hone par batana')).toEqual(['BP_REVIEW']);
    expect(flagsOf('BP 150/100, sir dard hai')).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
  });

  it('keeps BP 130/90 without symptoms missing with a null value', () => {
    const result = parse('BP 130/90');
    expect(result.fields.symptoms).toMatchObject({ value: null, state: 'missing' });
  });
});

describe('phase2 fix: medicine findings per concept', () => {
  it.each([
    ['IFA aur TT de diya', { IFA: 'present', TT: 'present' }],
    ['IFA और TT दिया', { IFA: 'present', TT: 'present' }],
    ['TT aur IFA diya', { TT: 'present', IFA: 'present' }],
    ['IFA diya, TT diya', { IFA: 'present', TT: 'present' }],
    ['IFA de diya, TT kal dena hai', { IFA: 'present', TT: 'not_reported' }],
    ['IFA nahi diya, TT diya', { IFA: 'absent', TT: 'present' }],
    ['IFA diya aur TT nahi diya', { IFA: 'present', TT: 'absent' }],
    ['IFA aur TT nahi diya', { IFA: 'absent', TT: 'absent' }],
    ['IFA aur TT ke baare mein baat ki', { IFA: 'not_reported', TT: 'not_reported' }],
    ['IFA aur TT kal dena hai', { IFA: 'not_reported', TT: 'not_reported' }],
    ['IFA de diya, IFA de diya', { IFA: 'present' }],
    ['IFA ya TT diya', { IFA: 'ambiguous', TT: 'ambiguous' }],
  ])('per-concept status for "%s"', (text, expected) => {
    expect(statusMap(parse(text).fields.medicinesGiven)).toEqual(expected);
  });

  it.each([
    ['IFA aur TT de diya', ['IFA', 'TT']],
    ['IFA और TT दिया', ['IFA', 'TT']],
    ['TT aur IFA diya', ['TT', 'IFA']],
    ['IFA diya, TT diya', ['IFA', 'TT']],
    ['IFA de diya, TT kal dena hai', ['IFA']],
    ['IFA nahi diya, TT diya', ['TT']],
    ['IFA diya aur TT nahi diya', ['IFA']],
    ['IFA aur TT nahi diya', []],
    ['IFA de diya, IFA de diya', ['IFA']],
  ])('value for "%s"', (text, value) => {
    expect(parse(text).fields.medicinesGiven).toMatchObject({ value, state: 'needs_confirmation' });
  });

  it('leaves not_reported and uncertain medicine statements with null value', () => {
    expect(parse('IFA aur TT ke baare mein baat ki').fields.medicinesGiven).toMatchObject({ value: null, state: 'missing' });
    expect(parse('IFA aur TT kal dena hai').fields.medicinesGiven).toMatchObject({ value: null, state: 'missing' });
    expect(parse('IFA ya TT diya').fields.medicinesGiven).toMatchObject({ value: null, state: 'ambiguous' });
  });

  it('keeps undecided medicine text in notes', () => {
    expect(parse('IFA aur TT kal dena hai').notes).toBe('IFA aur TT kal dena hai');
  });
});

describe('phase2 fix: submitted sample', () => {
  it('still reports swelling and IFA as present', () => {
    const text = 'Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.';
    const result = parse(text);
    expect(result.fields.symptoms.value).toEqual(['swelling']);
    expect(result.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(statusMap(result.fields.symptoms)).toEqual({ swelling: 'present' });
    expect(statusMap(result.fields.medicinesGiven)).toEqual({ IFA: 'present' });
  });
});

describe('phase2 fix: paraphrases outside the listed rows', () => {
  it.each([
    ['khoon aana nahi hai', 'symptoms', { bleeding: 'absent' }],
    ['sujan hai, bukhar nahi hai', 'symptoms', { swelling: 'present', fever: 'absent' }],
    ['bleeding ke bare mein samjhaya', 'symptoms', { bleeding: 'not_reported' }],
    ['pehle sir dard tha', 'symptoms', { headache: 'ambiguous' }],
    ['kya bleeding hai?', 'symptoms', { bleeding: 'ambiguous' }],
    ['sir dard aur soojan hai', 'symptoms', { headache: 'present', swelling: 'present' }],
    ['bleeding aur sir dard nahi hai', 'symptoms', { bleeding: 'absent', headache: 'absent' }],
    ['agar sir dard ho to batana', 'symptoms', { headache: 'not_reported' }],
    ['soojan ho sakti hai', 'symptoms', { swelling: 'ambiguous' }],
    ['IFA diya jayega aur TT diya', 'medicinesGiven', { IFA: 'not_reported', TT: 'present' }],
    ['TT nahi, IFA diya', 'medicinesGiven', { TT: 'not_reported', IFA: 'present' }],
    ['IFA aur TT diya ya nahi', 'medicinesGiven', { IFA: 'ambiguous', TT: 'ambiguous' }],
  ] as const)('paraphrase "%s" on %s', (text, which, expected) => {
    const result = parse(text);
    expect(statusMap(result.fields[which])).toEqual(expected);
  });

  it('general absence still means explicit absence', () => {
    expect(parse('koi lakshan nahi').fields.symptoms).toMatchObject({ value: [], state: 'needs_confirmation' });
    expect(parse('no medicines given').fields.medicinesGiven).toMatchObject({ value: [], state: 'needs_confirmation' });
  });

  it('a general medicine absence contradicted by a given medicine stays ambiguous', () => {
    expect(parse('no medicines given, IFA diya').fields.medicinesGiven).toMatchObject({ value: null, state: 'ambiguous' });
  });

  it('a preposed negative after a present symptom is not silently attributed', () => {
    expect(parse('bleeding hai no sir dard').fields.symptoms).toMatchObject({ value: null, state: 'ambiguous' });
  });
});

describe('phase2 fix: findings metadata', () => {
  it('every finding carries non-empty evidence and the field value equals present concepts', () => {
    const result = parse('IFA aur TT de diya, bleeding nahi hai, sir dard hai');
    for (const field of [result.fields.symptoms, result.fields.medicinesGiven]) {
      for (const finding of field.findings ?? []) expect(finding.evidence.length).toBeGreaterThan(0);
      const present = (field.findings ?? []).filter(({ status }) => status === 'present').map(({ concept }) => concept);
      if (field.state !== 'ambiguous') expect(field.value).toEqual(present);
    }
  });
});

describe('phase2 fix: predicate closes the fact before a later instruction (D1, unseen paraphrases)', () => {
  it.each([
    ['soojan hai, ANM ko bataya', 'symptoms', { swelling: 'present' }],
    ['bleeding ho rahi hai isliye ANM ko batana hai', 'symptoms', { bleeding: 'present' }],
    ['sir dard hai aur ANM ko batana hai', 'symptoms', { headache: 'present' }],
    ['khoon aa raha hai, dhyan rakhna', 'symptoms', { bleeding: 'present' }],
    ['IFA diya ANM ko batana hai', 'medicinesGiven', { IFA: 'present' }],
    ['IFA de diya, ANM se baat ki', 'medicinesGiven', { IFA: 'present' }],
  ] as const)('"%s" keeps %s facts established by the predicate', (text, which, expected) => {
    expect(statusMap(parse(text).fields[which])).toEqual(expected);
  });

  it('a predicate-closed present bleeding raises BLEEDING_REVIEW', () => {
    expect(flagsOf('Bleeding hai ANM ko batana hai')).toContain('BLEEDING_REVIEW');
  });

  it('an instruction before the predicate still means not_reported', () => {
    expect(statusMap(parse('Bleeding hone par ANM ko batana hai').fields.symptoms)).toEqual({ bleeding: 'not_reported' });
  });
});

describe('phase2 fix: uncertainty, coordination, and medicine administration (D2, D3, D5, D6, D7)', () => {
  it.each([
    ['bleeding ka pata nahi', 'symptoms', { bleeding: 'ambiguous' }],
    ['Bleeding aur khoon nahi hai', 'symptoms', { bleeding: 'ambiguous' }],
    ['TT nahi lagaya, IFA diya', 'medicinesGiven', { TT: 'absent', IFA: 'present' }],
    ['IFA aur TT dono diye', 'medicinesGiven', { IFA: 'present', TT: 'present' }],
    ['IFA kal diya', 'medicinesGiven', { IFA: 'present' }],
    ['IFA de diya aur TT bhi', 'medicinesGiven', { IFA: 'present', TT: 'ambiguous' }],
    ['TT lagaya, IFA dena hai', 'medicinesGiven', { TT: 'present', IFA: 'not_reported' }],
  ] as const)('"%s" gives the expected per-concept status', (text, which, expected) => {
    expect(statusMap(parse(text).fields[which])).toEqual(expected);
  });

  it('a completed administration with a separate plan verb is ambiguous; a passive future is planned', () => {
    expect(statusMap(parse('IFA diya dena hai').fields.medicinesGiven)).toEqual({ IFA: 'ambiguous' });
    expect(statusMap(parse('IFA diya jayega').fields.medicinesGiven)).toEqual({ IFA: 'not_reported' });
    expect(statusMap(parse('TT lagaya jayega').fields.medicinesGiven)).toEqual({ TT: 'not_reported' });
  });

  it('the Roman medicine administration words are recognised as present administrations', () => {
    expect(statusMap(parse('TT lagayi').fields.medicinesGiven)).toEqual({ TT: 'present' });
    expect(statusMap(parse('IFA lag gaya').fields.medicinesGiven)).toEqual({ IFA: 'present' });
  });
});
