import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import type { ParseContext } from '../../src/domain/engineContracts';
import { formatBPReadback, formatMonthsReadback } from '../../src/domain/language/numberToWords';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { INVALID_TRANSCRIPT, MULTIPLE_REVIEW_TRANSCRIPT, NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';

const beneficiary = createBeneficiaries(fixedClock)[0]!;
const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'parser-draft-P01' });
const context: ParseContext = { draft, source: 'sample' };
const parse = (text: string, visitDate = '2026-11-27') => parseVisit(text, { ...context, draft: { ...draft, visitDate } });

describe('targeted follow-up interval answers', () => {
  it.each([
    ['5 days', '2026-12-02'], ['पांच दिन', '2026-12-02'], ['५ दिन', '2026-12-02'],
    ['5 weeks', '2027-01-01'], ['पांच हफ्ते', '2027-01-01'], ['पाँच सप्ताह', '2027-01-01'],
    ['in 5 days', '2026-12-02'], ['5 weeks later', '2027-01-01'],
  ])('resolves %s from the visit date and requires confirmation', (answer, expected) => {
    const result = parseTargetedField('followUpDate', answer, { ...context, draft: { ...draft, visitDate: '2026-11-27' } });
    expect(result.candidate).toMatchObject({ value: expected, state: 'needs_confirmation', confirmedAt: null });
    expect(result.candidate.evidence).toContain(answer);
  });

  it('does not turn unrelated intervals or competing answers into a date', () => {
    expect(parse('5 days').fields.followUpDate.state).toBe('missing');
    expect(parse('IFA 5 days').fields.followUpDate.state).toBe('missing');
    expect(parseTargetedField('followUpDate', '5 days and 5 weeks', context).candidate.state).toBe('ambiguous');
    expect(parseTargetedField('followUpDate', 'IFA 5 days', context).candidate.value).toBeNull();
  });
});

describe('Phase 2 contextual parser / specification U01–U28', () => {
  it('U01: processes the full submitted transcript into real unconfirmed candidates', () => {
    const result = parse(PRIMARY_TRANSCRIPT);
    expect(result.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(result.fields.monthsPregnant.value).toBe(7);
    expect(result.fields.followUpDate.value).toBe('2026-12-04');
    expect(result.fields.symptoms.value).toEqual(['swelling']);
    expect(result.fields.medicinesGiven.value).toEqual(['IFA']);
    for (const field of Object.values(result.fields)) {
      expect(field.state).toBe('needs_confirmation');
      expect(field.confirmedVersion).toBeNull();
      expect(field.confirmedAt).toBeNull();
    }
  });

  it('U01b: normal-reading sample uses the same engine with its actual BP', () => {
    expect(parse(NORMAL_TRANSCRIPT).fields.bp.value).toEqual({ systolic: 120, diastolic: 80 });
  });

  it('U02: Hindi script and Devanagari digits preserve unknown optional fields', () => {
    const result = parse('सात महीने, बीपी १३०/९०, एक हफ्ते बाद');
    expect(result.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(result.fields.monthsPregnant.value).toBe(7);
    expect(result.fields.followUpDate.value).toBe('2026-12-04');
    expect(result.fields.symptoms.value).toBeNull();
    expect(result.fields.medicinesGiven.value).toBeNull();
  });

  it('U03: parses anchored Hindi number words rather than unrelated numeric contexts', () => {
    const result = parse('BP ek sau tees upar nabbe');
    expect(result.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(result.fields.monthsPregnant.state).toBe('missing');
    expect(result.fields.followUpDate.state).toBe('missing');
  });

  it('U04: documented limited dialect aliases map to canonical symptom codes', () => {
    const result = parse('7 mahino, sujan, tav, matho dukhe');
    expect(result.fields.monthsPregnant.value).toBe(7);
    expect(result.fields.symptoms.value).toEqual(['swelling', 'fever', 'headache']);
    expect(result.fields.bp.state).toBe('missing');
  });

  it('U05: multiple-review sample never invents missing months or dates', () => {
    const result = parse(MULTIPLE_REVIEW_TRANSCRIPT);
    expect(result.fields.bp.value).toEqual({ systolic: 150, diastolic: 100 });
    expect(result.fields.symptoms.value).toEqual(['headache']);
    expect(result.fields.monthsPregnant.state).toBe('missing');
    expect(result.fields.followUpDate.state).toBe('missing');
  });

  it('U06: invalid BP remains its actual value with original evidence', () => {
    const result = parse(INVALID_TRANSCRIPT);
    expect(result.fields.bp).toMatchObject({ value: { systolic: 13, diastolic: 90 }, state: 'invalid' });
    expect(result.fields.bp.evidence).toContain('BP 13 by 90');
    expect(result.notes).toContain('13');
  });

  it.each([[70, 40], [250, 150]])('U07: range boundary %i/%i requires confirmation', (systolic, diastolic) => {
    expect(parse(`BP ${systolic}/${diastolic}`).fields.bp).toMatchObject({
      value: { systolic, diastolic }, state: 'needs_confirmation', confirmedVersion: null,
    });
  });

  it.each([[69, 40], [251, 90], [120, 39], [200, 151], [130.5, 90], [-130, 90], [130, 90.5]])('U08: invalid BP %s/%s is not clamped or rounded', (systolic, diastolic) => {
    expect(parse(`BP ${systolic}/${diastolic}`).fields.bp).toMatchObject({ value: { systolic, diastolic }, state: 'invalid' });
  });

  it.each([[90, 130], [90, 90]])('U09: reversed/equal pair %i/%i is never swapped', (systolic, diastolic) => {
    expect(parse(`BP ${systolic}/${diastolic}`).fields.bp).toMatchObject({ value: { systolic, diastolic }, state: 'invalid' });
  });

  it.each([[139, 89], [140, 89], [139, 90], [130, 90]])('U10: threshold inputs retain the exact %i/%i pair for the rules engine', (systolic, diastolic) => {
    expect(parse(`BP ${systolic}/${diastolic}`).fields.bp.value).toEqual({ systolic, diastolic });
  });

  it('U11/I22: explicitly absent bleeding differs from present and unknown', () => {
    expect(parse('bleeding hai').fields.symptoms.value).toEqual(['bleeding']);
    const absent = parse('bleeding nahi hai').fields.symptoms;
    expect(absent.value).toEqual([]);
    expect(absent.evidence).toContain('bleeding nahi hai');
    expect(parse('कोई अनजान बात').fields.symptoms.value).toBeNull();
    expect(parse('bleeding shayad').fields.symptoms.state).toBe('ambiguous');
  });

  it('U12: negated headache is not an affirmative symptom', () => {
    const result = parse('BP 150/100, sir dard nahi hai');
    expect(result.fields.bp.value).toEqual({ systolic: 150, diastolic: 100 });
    expect(result.fields.symptoms.value).toEqual([]);
    expect(result.fields.symptoms.evidence).toContain('sir dard nahi hai');
  });

  it.each(['IFA kal dena hai', 'TT ke baare mein baat ki'])('U13: plans/discussion stay unadministered and in notes: %s', (text) => {
    const result = parse(text);
    expect(result.fields.medicinesGiven.value).toBeNull();
    expect(result.notes).toBe(text);
  });

  it('U14: only explicitly reported administrations become medicine candidates', () => {
    expect(parse('TT diya, IFA de diya').fields.medicinesGiven.value).toEqual(['TT', 'IFA']);
    expect(parse('IFA nahi diya').fields.medicinesGiven.value).toEqual([]);
    expect(parse('butter aur letter').fields.medicinesGiven.value).toBeNull();
  });

  it.each(['BP 130/90 aur BP 150/100', 'BP 130/90 aur 150/100', 'BP 130/90, 150/100'])('U15: competing readings require clarification: %s', (text) => {
    const result = parse(text);
    expect(result.fields.bp.state).toBe('ambiguous');
    expect(result.fields.bp.value).toBeNull();
    expect(result.notes).toBe(text);
    expect(result.ambiguities).toContainEqual(expect.objectContaining({ field: 'bp' }));
  });

  it('U16: age/dose numbers are not BP or dates and remain accessible', () => {
    const result = parse('umar 25, IFA 30, saat mahine');
    expect(result.fields.bp.state).toBe('missing');
    expect(result.fields.followUpDate.state).toBe('missing');
    expect(result.fields.monthsPregnant.value).toBe(7);
    expect(result.notes).toContain('umar 25');
    expect(result.notes).toContain('IFA 30');
  });

  it.each([0, 11, 7.5, -1])('U17: pregnancy %s months remains invalid', (value) => {
    expect(parse(`${value} mahine`).fields.monthsPregnant).toMatchObject({ value, state: 'invalid' });
  });

  it.each([1, 10])('U18: pregnancy %i months requires confirmation', (value) => {
    expect(parse(`${value} mahine`).fields.monthsPregnant).toMatchObject({ value, state: 'needs_confirmation' });
  });

  it('U19: kal cannot silently select tomorrow or yesterday', () => {
    expect(parse('kal follow-up').fields.followUpDate).toMatchObject({ value: null, state: 'ambiguous' });
  });

  it.each(['7 din baad', 'ek hafte baad', '७ दिन बाद', 'एक हफ्ते बाद'])('U20: resolves %s from injected IST visit date', (text) => {
    expect(parse(text).fields.followUpDate).toMatchObject({ value: '2026-12-04', state: 'needs_confirmation' });
    expect(parse(text, '2026-12-28').fields.followUpDate.value).toBe('2027-01-04');
  });

  it('U21: rejects past/invalid dates without rollover or inferred years', () => {
    expect(parse('follow-up 2026-11-26').fields.followUpDate.state).toBe('invalid');
    expect(parse('follow-up 31 February 2027').fields.followUpDate).toMatchObject({ value: null, state: 'invalid' });
    expect(parse('follow-up 31/02/2027').fields.followUpDate.state).toBe('invalid');
    expect(parseTargetedField('followUpDate', '31 February', context).candidate.state).toBe('invalid');
  });

  it('U22: unknown dialect/medical details are kept verbatim in residual notes', () => {
    const result = parse('BP 128/82, अज्ञात स्थानीय बोली, xyz foobar 37');
    expect(result.fields.bp.value).toEqual({ systolic: 128, diastolic: 82 });
    expect(result.notes).toContain('अज्ञात स्थानीय बोली');
    expect(result.notes).toContain('xyz foobar 37');
  });

  it.each(['', '...', '???'])('U23: empty/noise input creates zero clinical facts: %s', (text) => {
    expect(Object.values(parse(text).fields).every(({ value, state }) => value === null && state === 'missing')).toBe(true);
  });

  it('U24: speech cannot assign identity, stage, ID or workflow states', () => {
    const before = structuredClone(draft);
    const result = parse('Sunita Mahesh, P05 ANC-4, BP 130/90');
    expect(draft).toEqual(before);
    expect(result).not.toHaveProperty('beneficiaryId');
    expect(result).not.toHaveProperty('id');
    expect(result).not.toHaveProperty('ancStage');
    expect(result).not.toHaveProperty('syncStatus');
    expect(result.notes).toContain('Sunita Mahesh');
    expect(Object.keys(result.fields).sort()).toEqual(['bp', 'followUpDate', 'medicinesGiven', 'monthsPregnant', 'symptoms']);
  });

  it('U25: deterministic parse retains original evidence through Unicode normalization', () => {
    const text = '  सात महीने; बीपी  १३०／९०, एक हफ्ते बाद; unknown Ａ４ ';
    const first = parse(text);
    expect(parse(text)).toEqual(first);
    expect(first.transcript).toBe(text);
    expect(first.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    for (const span of first.evidenceSpans) expect(span.text).toBe(text.slice(span.start, span.end));
    expect(first.fields.bp.evidence).toContain('बीपी  १३०／९०');
    expect(first.notes).toContain('unknown Ａ４');
  });

  it('U26: irregular numeral forms are interpreted only in their requested context', () => {
    expect(parse('BP ek sau iktalis by nabbe').fields.bp.value).toEqual({ systolic: 141, diastolic: 90 });
    expect(parseTargetedField('monthsPregnant', 'untees', context).candidate).toMatchObject({ value: 29, state: 'invalid' });
    expect(parseTargetedField('monthsPregnant', 'sattais', context).candidate).toMatchObject({ value: 27, state: 'invalid' });
    expect(parse('BP unknown upar nabbe').fields.bp.state).toBe('invalid');
  });

  it('U27: confidently mapped blurred-vision phrase is explicit present evidence', () => {
    const result = parse('BP 130/90, aankhon ke aage dhundhla');
    expect(result.fields.symptoms.value).toEqual(['blurred_vision']);
    expect(result.fields.symptoms.evidence).toContain('aankhon ke aage dhundhla');
  });

  it('U28: generated Hindi BP/month read-back round-trips through the actual contextual parser', () => {
    for (const [systolic, diastolic] of [[130, 90], [120, 80], [70, 40], [250, 150]]) {
      const bp = { systolic: systolic!, diastolic: diastolic! };
      expect(parse(`BP ${formatBPReadback(bp)}`).fields.bp.value).toEqual(bp);
    }
    expect(formatBPReadback({ systolic: 130, diastolic: 90 })).toBe('एक सौ तीस बाय नब्बे');
    expect(parse(formatMonthsReadback(7)).fields.monthsPregnant.value).toBe(7);
  });
});

describe('parser safety, context and targeted answers', () => {
  it.each(['130/90', 'umar 25, IFA 30', '7 hafte pregnant', 'ANC-3'])('does not invent anchored BP/months from %s', (text) => {
    const result = parse(text);
    expect(result.fields.bp.value).toBeNull();
    expect(result.fields.monthsPregnant.value).toBeNull();
  });

  it('targeted BP allows its pair without a repeated anchor and keeps unrelated details as notes', () => {
    const result = parseTargetedField('bp', '130 by 90, saat mahine, Sunita Mahesh', { ...context, source: 'typed' });
    expect(result.candidate).toMatchObject({ value: { systolic: 130, diastolic: 90 }, state: 'needs_confirmation', source: 'typed' });
    expect(result).not.toHaveProperty('fields');
    expect(result.notes).toContain('saat mahine');
    expect(result.notes).toContain('Sunita Mahesh');
  });

  it('keeps alternative single components and pregnancy numbers ambiguous', () => {
    expect(parse('BP 130 by 90 ya 100').fields.bp).toMatchObject({ value: null, state: 'ambiguous' });
    expect(parse('saat ya aath mahine').fields.monthsPregnant).toMatchObject({ value: null, state: 'ambiguous' });
    expect(parseTargetedField('monthsPregnant', 'saat ya aath', context).candidate.state).toBe('ambiguous');
  });

  it.each(['BP 130 by 80 se 90', 'BP 130 by 80 to 90', 'BP 130 by 80 से 90', 'BP 130 by 80 तक 90'])('does not choose the first diastolic value from a linked range: %s', (text) => {
    expect(parse(text).fields.bp).toMatchObject({ value: null, state: 'ambiguous' });
  });

  it('does not let a range linker consume an unrelated next anchored field', () => {
    const result = parse('BP 130 by 80 to follow-up 7 din baad');
    expect(result.fields.bp).toMatchObject({ value: { systolic: 130, diastolic: 80 }, state: 'needs_confirmation' });
    expect(result.fields.followUpDate.value).toBe('2026-12-04');
  });

  it.each(['7-8 mahine', '7 se 8 mahine', '1/2 mahine'])('does not select a suffix from an unsupported range/fraction: %s', (text) => {
    expect(parse(text).fields.monthsPregnant).toMatchObject({ value: null, state: 'ambiguous' });
  });

  it('preserves unknown adjectives/dosage details inside an understood clause', () => {
    const result = parse('IFA 30 mg de diya, soojan foobar');
    expect(result.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(result.fields.symptoms.value).toEqual(['swelling']);
    expect(result.notes).toContain('30 mg');
    expect(result.notes).toContain('foobar');
  });

  it.each(['bleeding hai, bleeding nahi hai'])('requires clarification for mixed/contradictory optional facts: %s', (text) => {
    const result = parse(text);
    expect(result.fields.symptoms).toMatchObject({ state: 'ambiguous', value: null });
    expect(result.notes).toBe(text);
  });

  it('negation never propagates across unrelated clauses or symptoms', () => {
    expect(parse('IFA nahi diya, sir dard').fields.symptoms.value).toEqual(['headache']);
    expect(parse('no bleeding').fields.symptoms.value).toEqual([]);
    expect(parse('bleeding nahi hai, sir dard nahi hai').fields.symptoms.value).toEqual([]);
    const mixed = parse('bleeding hai no sir dard');
    expect(mixed.fields.symptoms).toMatchObject({ value: null, state: 'ambiguous' });
    expect(mixed.fields.symptoms.evidence).toContain('bleeding hai');
    expect(mixed.fields.symptoms.evidence).toContain('no sir dard');
  });

  it.each(['shayad bleeding hai', 'maybe bleeding', 'शायद सिर दर्द है', 'bleeding hai ya nahi', '? bleeding'])('keeps uncertain or alternative symptom statements unresolved: %s', (text) => {
    expect(parse(text).fields.symptoms.state).toBe('ambiguous');
    expect(parse(text).notes).toContain(text);
  });

  it.each(['IFA diya jayega', 'TT दिया जाएगा'])('does not convert future passive plans into administration: %s', (text) => {
    expect(parse(text).fields.medicinesGiven.value).toBeNull();
    expect(parse(text).notes).toBe(text);
  });

  it.each(['no symptoms', 'koi lakshan nahi', 'कोई लक्षण नहीं'])('recognizes bounded explicit general symptom absence: %s', (text) => {
    const result = parse(text);
    expect(result.fields.symptoms).toMatchObject({ value: [], state: 'needs_confirmation' });
    expect(result.fields.symptoms.evidence).toContain(text);
  });

  it.each(['no medicines given', 'koi dawa nahi di', 'कोई दवा नहीं दी'])('recognizes bounded explicit general nonadministration: %s', (text) => {
    const result = parse(text);
    expect(result.fields.medicinesGiven).toMatchObject({ value: [], state: 'needs_confirmation' });
    expect(result.fields.medicinesGiven.evidence).toContain(text);
  });

  it('requires clarification for contradicted/uncertain general absence and scopes negatives by field', () => {
    expect(parse('no symptoms, bleeding hai').fields.symptoms).toMatchObject({ value: null, state: 'ambiguous' });
    expect(parse('maybe no symptoms').fields.symptoms.state).toBe('ambiguous');
    expect(parse('no medicines given, IFA diya').fields.medicinesGiven.state).toBe('ambiguous');
    expect(parse('IFA diya no symptoms').fields.medicinesGiven.value).toEqual(['IFA']);
    expect(parse('bleeding hai no medicines given').fields.symptoms.value).toEqual(['bleeding']);
  });

  it('does not interpret a medicine schedule or DOB as a follow-up date', () => {
    expect(parse('IFA 7 din baad dena hai').fields.followUpDate.state).toBe('missing');
    expect(parse('DOB 2026-12-04').fields.followUpDate.state).toBe('missing');
    expect(parseTargetedField('followUpDate', '2026-12-04', context).candidate.value).toBe('2026-12-04');
    expect(parse('BP 130/90, 27/12/2026').fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(parse('follow-up 2026-12-04 aur DOB 2027-01-02').fields.followUpDate.value).toBe('2026-12-04');
  });

  it.each(['follow-up 04/12/2026', 'follow-up 2026-12-04 aur 2026-12-05', 'kal follow-up, 7 din baad'])('does not choose an ambiguous calendar reading: %s', (text) => {
    expect(parse(text).fields.followUpDate.state).toBe('ambiguous');
  });

  it.each(['follow-up 27/12/2026', 'follow-up 27 December 2026', 'follow-up २७ दिसंबर २०२६'])('accepts explicit unambiguous calendar dates: %s', (text) => {
    expect(parse(text).fields.followUpDate).toMatchObject({ value: '2026-12-27', state: 'needs_confirmation' });
  });

  it('rejects invalid injected context rather than relying on host timezone or clock', () => {
    expect(() => parse('7 din baad', '2026-02-31')).toThrow(RangeError);
  });
});
