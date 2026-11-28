import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { normalizeMedicalTranscript } from '../../src/domain/language/medical';
import { parseNumber } from '../../src/domain/language/numbers';
import { parseVisit } from '../../src/domain/parser/parseVisit';
const draft = { ...createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock, createId: () => 'p7c' }), visitDate: '2026-11-28' };
const parse = (text: string) => parseVisit(text, { draft, source: 'browser' });

describe('Phase 7C medical extraction with original evidence', () => {
  it.each(['BP one thirty over ninety', 'B.P. 130/90', 'B P ek sau tees by nabbe', 'बी.पी. एक सौ तीस बाय नब्बे', '130/90 BP hai', 'BP was 130/90', 'one thirty over ninety blood pressure', 'Blood pressure one hundred and thirty over ninety'])('reads explicit BP: %s', (text) => {
    const result = parse(text);
    expect(result.fields.bp).toMatchObject({ value: { systolic: 130, diastolic: 90 }, state: 'needs_confirmation', confirmedVersion: null });
    for (const span of result.evidenceSpans) expect(text.slice(span.start, span.end)).toBe(span.text);
    expect(result.transcript).toBe(text);
  });
  it.each(['I.F.A. दे दिया है', 'I F A de di hai', 'आई एफ़ ए दे दिया है', 'iron folic acid administered', 'आयरन फोलिक एसिड दे दिया है'])('reads explicit medicine: %s', (text) => {
    expect(parse(text).fields.medicinesGiven.value).toEqual(['IFA']);
  });
  it.each([
    ['I.F.A. nahi diya', 'absent'], ['आई एफ ए कल देना है', 'not_reported'],
    ['iron folic acid discussed', 'not_reported'], ['IFA shayad diya', 'ambiguous'],
    ['pehle IFA diya tha', 'ambiguous'],
    ['IFA will be given', 'not_reported'], ['TT prescribed', 'not_reported'],
    ['TT लगाने की सलाह दी', 'not_reported'], ['IFA lene ki salah di', 'not_reported'],
  ])('keeps medicine context: %s', (text, status) => {
    const field = parse(text).fields.medicinesGiven;
    expect(field.findings?.[0]?.status).toBe(status);
    expect(field.value ?? []).not.toContain('IFA');
  });
  it.each(['एक सप्ताह बाद फॉलो-अप', 'अगले हफ्ते फॉलो-अप', 'तीन दिन बाद फिर मिलना है'])('resolves contextual follow-up: %s', (text) => {
    expect(parse(text).fields.followUpDate.value).toBe(text.startsWith('तीन') ? '2026-12-01' : '2026-12-05');
  });
  it.each(['teen din baad dawa lena hai', 'दवाई एक सप्ताह बाद देना है', 'सात दिन बाद यात्रा करनी है'])('does not turn an unrelated future interval into an appointment: %s', (text) => {
    expect(parse(text).fields.followUpDate.value).toBeNull();
  });
  it('preserves the observed corrupted transcript without restoring omitted clinical facts', () => {
    const text = 'सात महीने की गर्भवती है पे एक 130 बनाए पाओं में हल्की सूजन है दे दिया है एक हफ़्ते बाद अप करना है';
    const result = parse(text);
    expect(result.fields.monthsPregnant.value).toBe(7);
    expect(result.fields.symptoms.value).toEqual(['swelling']);
    expect(result.fields.bp.value).toBeNull();
    expect(result.fields.medicinesGiven.value).toBeNull();
    expect(result.fields.followUpDate.value).toBeNull();
    expect(result.notes).toContain('130');
    expect(result.transcript).toBe(text);
  });
  it.each(['BP 130', 'दवाई दे दी है', 'दे दिया है'])('does not invent missing facts: %s', (text) => {
    const result = parse(text);
    expect(result.fields.bp.value).toBeNull();
    expect(result.fields.medicinesGiven.value).toBeNull();
  });
  it('rejects invalid pairs and competing/historical/uncertain readings', () => {
    expect(parse('BP 13 by 90').fields.bp.state).toBe('invalid');
    for (const text of ['BP 130/90 aur 150/100', 'pehle BP 130/90 tha', 'BP 130/90 nahi hai']) {
      expect(parse(text).fields.bp.state).toBe('ambiguous');
    }
  });
  it('separates adjacent BP and pregnancy values without punctuation', () => {
    const result = parse('BP 120/80 6 mahine');
    expect(result.fields.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(result.fields.monthsPregnant.value).toBe(6);
  });
  it('does not record either side of a medicine either/or as given', () => {
    const field = parse('IFA diya ya TT diya').fields.medicinesGiven;
    expect(field.value).toBeNull();
    expect(field.state).toBe('ambiguous');
    expect(field.findings?.every(({ status }) => status === 'ambiguous')).toBe(true);
  });
  it('does not turn an alternative unknown symptom into a definite known finding', () => {
    const field = parse('sir dard hai ya chakkar').fields.symptoms;
    expect(field.value).toBeNull();
    expect(field.findings?.[0]).toMatchObject({ concept: 'headache', status: 'ambiguous', context: 'alternative' });
  });
  it('does not assign an explicitly attributed neighbor BP to the selected beneficiary', () => {
    const result = parse('मेरी पड़ोसन का BP 120/80 था, मुझे 6 महीने हैं');
    expect(result.fields.bp.value).toBeNull();
    expect(result.fields.bp.state).toBe('ambiguous');
    expect(result.fields.monthsPregnant.value).toBe(6);
  });
  it.each([
    ['follow-up in seven days', '2026-12-05'], ['come after 2 weeks', '2026-12-12'],
    ['follow-up on December 20 2026', '2026-12-20'],
  ])('reads explicit English follow-up: %s', (text, date) => {
    expect(parse(text).fields.followUpDate.value).toBe(date);
  });
  it('exposes a separate matching representation with exact abbreviation spans', () => {
    const input = 'आई एफ़ ए दे दी, B.P. १३०/९०';
    const result = normalizeMedicalTranscript(input);
    expect(result.original).toBe(input);
    expect(result.tokens.map((token) => token.text)).toContain('ifa');
    expect(result.tokens.find((token) => token.text === 'bp')).toMatchObject({ start: input.indexOf('B.P.'), end: input.indexOf('B.P.') + 4 });
    expect(parseNumber('twenty-five')).toEqual({ status: 'parsed', value: 25 });
    expect(parseNumber('one thirty').status).toBe('unrecognized');
  });
});
