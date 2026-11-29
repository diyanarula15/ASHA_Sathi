import { describe, expect, it } from 'vitest';
import { addCalendarMonths } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import type { ParseContext } from '../../src/domain/engineContracts';
import { normalizeMedicalTranscript } from '../../src/domain/language/medical';
import { normalizeText } from '../../src/domain/language/normalize';
import { parseBPNumber, parseNumber, parseOrdinal } from '../../src/domain/language/numbers';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import type { ReportedFinding } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

const beneficiary = createBeneficiaries(fixedClock)[0]!;
const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'speech-fixes-draft' });
const context: ParseContext = { draft, source: 'sample' };
const parse = (text: string, visitDate = '2026-11-28') =>
  parseVisit(text, { ...context, draft: { ...draft, visitDate } });

const statusMap = (findings: readonly ReportedFinding[] | undefined): Record<string, string> =>
  Object.fromEntries((findings ?? []).map(({ concept, status }) => [concept, status]));

function expectExactEvidenceSpans(text: string, result: ReturnType<typeof parse>): void {
  for (const span of result.evidenceSpans) {
    expect(text.slice(span.start, span.end)).toBe(span.text);
  }
}

describe('Unicode & script normalization fixes', () => {
  it('strips ZWNJ/ZWJ without splitting tokens and keeps UTF-16 evidenceSpans exact', () => {
    const text = 'बी\u200Cपी 130/90, आ\u200Dँखों के आगे धुंधला, सात म\u200Cहीने';
    const result = parse(text);
    expect(result.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(result.fields.symptoms.value).toEqual(['blurred_vision']);
    expect(result.fields.monthsPregnant.value).toBe(7);
    expectExactEvidenceSpans(text, result);
  });

  it('normalizes nukta variants (NFC and decomposed) while keeping ड़/ढ़ intact', () => {
    expect(normalizeText('\u0958\u0959\u095A\u095B\u095E')).toBe('कखगजफ');
    expect(normalizeText('क़ ख़ ग़ ज़ फ़')).toBe('क ख ग ज फ');
    expect(normalizeText('अड़तीस अड़तालीस सड़सठ अड़सठ')).toBe('अड़तीस अड़तालीस सड़सठ अड़सठ');
    expect(parseNumber('अड़तीस')).toEqual({ status: 'parsed', value: 38 });
    expect(parseNumber('अड़तालीस')).toEqual({ status: 'parsed', value: 48 });
    expect(parseNumber('सड़सठ')).toEqual({ status: 'parsed', value: 67 });
    expect(parseNumber('अड़सठ')).toEqual({ status: 'parsed', value: 68 });
  });

  it('unifies chandrabindu and anusvara for matching while keeping original evidenceSpans', () => {
    expect(normalizeText('पाँच')).toBe(normalizeText('पांच'));
    expect(normalizeText('आँखों')).toBe(normalizeText('आंखों'));
    expect(normalizeText('हाँ')).toBe(normalizeText('हां'));
    expect(normalizeText('जाँच')).toBe(normalizeText('जांच'));
    const text = 'पाँच महीने, आँखों के आगे धुंधला, अगली जाँच सात दिन बाद';
    const result = parse(text);
    expect(result.fields.monthsPregnant.value).toBe(5);
    expect(result.fields.symptoms.value).toEqual(['blurred_vision']);
    expect(result.fields.followUpDate.value).toBe('2026-12-05');
    expectExactEvidenceSpans(text, result);
  });
});

describe('Medical abbreviation & ASR homophone normalization', () => {
  it('maps single-token आईएफए, आईएफ़ए, टीटी, बीपी without eating trailing sentence breaks', () => {
    expect(normalizeMedicalTranscript('आईएफए दे दिया। टीटी भी। बीपी १३०/९०').tokens.map((t) => t.text))
      .toEqual(['ifa', 'दे', 'दिया', '.', 'tt', 'भी', '.', 'bp', '130', '/', '90']);
    expect(normalizeMedicalTranscript('आईएफ़ए दिया').tokens.map((t) => t.text)).toContain('ifa');
  });

  it('splits fused Devanagari hundreds with exact shared UTF-16 offsets', () => {
    const text = 'बीपी एकसौ तीस बाय नब्बे, दूसरा एकसो बीस बाय दोसौ';
    const med = normalizeMedicalTranscript(text);
    expect(med.tokens.map((t) => t.text)).toContain('एक');
    expect(med.tokens.map((t) => t.text)).toContain('सौ');
    const bpText = 'बीपी एकसो तीस बाय असी';
    const parsed = parse(bpText);
    expect(parsed.fields.bp.value).toEqual({ systolic: 130, diastolic: 80 });
    expectExactEvidenceSpans(bpText, parsed);
    const bpText2 = 'बीपी दोसौ दस बाय नभे';
    const parsed2 = parse(bpText2);
    expect(parsed2.fields.bp.value).toEqual({ systolic: 210, diastolic: 90 });
    expectExactEvidenceSpans(bpText2, parsed2);
  });

  it('normalizes context-safe सो -> सौ after single-digit multiplier without touching standalone सो', () => {
    expect(parse('बीपी एक सो तीस बाय नब्बे').fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    const standalone = normalizeMedicalTranscript('बच्चा सो रहा है');
    expect(standalone.tokens.map((t) => t.text)).toEqual(['बच्चा', 'सो', 'रहा', 'है']);
  });
});

describe('Number lexicon, compositions, BP shorthand, and ordinals', () => {
  it.each([
    ['छै', 6], ['छे', 6], ['उन्तीस', 29], ['इक्तीस', 31], ['छयालीस', 46],
    ['इक्कावन', 51], ['असी', 80], ['आसी', 80], ['नभे', 90], ['नभभे', 90], ['नब्वे', 90],
    ['sat', 7], ['chauda', 14], ['satar', 70], ['asi', 80], ['nabe', 90], ['nabbey', 90],
  ])('parses ASR number variant %s as %i', (input, expected) => {
    expect(parseNumber(input)).toEqual({ status: 'parsed', value: expected });
  });

  it('supports aur/and inside Hindi hundreds and expanded ambiguity splitters', () => {
    expect(parseNumber('एक सौ और तीस')).toEqual({ status: 'parsed', value: 130 });
    expect(parseNumber('दो सौ और बीस')).toEqual({ status: 'parsed', value: 220 });
    expect(parseNumber('एक सौ और')).toEqual({ status: 'unrecognized', input: 'एक सौ और' });
    expect(parseNumber('130 ya phir 140').status).toBe('ambiguous');
    expect(parseNumber('सात या फिर आठ').status).toBe('ambiguous');
    expect(parseNumber('सात अथवा आठ').status).toBe('ambiguous');
  });

  it('supports omitted one before hundred and English BP shorthands', () => {
    expect(parseNumber('hundred twenty')).toEqual({ status: 'parsed', value: 120 });
    expect(parseNumber('hundred')).toEqual({ status: 'unrecognized', input: 'hundred' });
    expect(parseBPNumber('hundred')).toEqual({ status: 'parsed', value: 100 });
    expect(parseBPNumber('hundred twenty')).toEqual({ status: 'parsed', value: 120 });
    expect(parseBPNumber('one ten')).toEqual({ status: 'parsed', value: 110 });
    expect(parseBPNumber('one fifteen')).toEqual({ status: 'parsed', value: 115 });
    expect(parseBPNumber('two ten')).toEqual({ status: 'parsed', value: 210 });
    expect(parseBPNumber('one oh five')).toEqual({ status: 'parsed', value: 105 });
    expect(parseBPNumber('one zero five')).toEqual({ status: 'parsed', value: 105 });
    expect(parseBPNumber('two oh five')).toEqual({ status: 'parsed', value: 205 });
    expect(parse('BP one ten over seventy').fields.bp.value).toEqual({ systolic: 110, diastolic: 70 });
    expect(parse('BP one oh five over seventy').fields.bp.value).toEqual({ systolic: 105, diastolic: 70 });
    expect(parse('BP hundred twenty over eighty').fields.bp.value).toEqual({ systolic: 120, diastolic: 80 });
  });

  it('parses Hindi and English ordinals via parseOrdinal', () => {
    for (const [word, value] of [
      ['पहला', 1], ['पहली', 1], ['पहले', 1],
      ['दूसरा', 2], ['तीसरा', 3], ['चौथा', 4],
      ['पांचवां', 5], ['पाँचवाँ', 5], ['छठा', 6], ['छठी', 6], ['छठे', 6],
      ['सातवां', 7], ['सातवें', 7], ['आठवां', 8], ['आठवें', 8],
      ['नौवां', 9], ['नौवें', 9], ['दसवां', 10], ['दसवीं', 10],
      ['first', 1], ['fifth', 5], ['tenth', 10],
      ['1st', 1], ['2nd', 2], ['3rd', 3], ['7th', 7], ['20th', 20], ['21st', 21], ['31st', 31],
    ] as const) {
      expect(parseOrdinal(word), word).toEqual({ status: 'parsed', value });
    }
    expect(parseOrdinal('7').status).toBe('unrecognized');
    expect(parseOrdinal('32nd').status).toBe('unrecognized');
  });
});

describe('Expanded aliases for symptoms, medicines, and follow-up anchors', () => {
  it('recognizes new symptom aliases', () => {
    expect(parse('सिरदर्द है, सुजन है').fields.symptoms.value).toEqual(['headache', 'swelling']);
    expect(parse('sirdard aur sardard hai').fields.symptoms.value).toEqual(['headache']);
    expect(parse('खून आया, रक्त स्राव, ब्लडिंग').fields.symptoms.value).toEqual(['bleeding']);
    expect(parse('khoon aaya, खून जा रहा है').fields.symptoms.value).toEqual(['bleeding']);
    expect(parse('blurry vision aur धुंधला दिख रहा है').fields.symptoms.value).toEqual(['blurred_vision']);
    expect(parse('dhundhla dikhta hai').fields.symptoms.value).toEqual(['blurred_vision']);
  });

  it('recognizes new medicine aliases', () => {
    expect(parse('आयरन की गोली खा ली, टिटनेस लगवाया').fields.medicinesGiven.value).toEqual(['IFA', 'TT']);
    expect(parse('iron tablet liya, tetanus laga').fields.medicinesGiven.value).toEqual(['IFA', 'TT']);
    expect(parse('फोलिक एसिड दिया गया').fields.medicinesGiven.value).toEqual(['IFA']);
  });

  it('recognizes new follow-up anchors', () => {
    expect(parse('agla checkup ek hafte baad').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('अगला चेकअप 7 दिन बाद').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('अगली चेकअप एक हफ्ते बाद').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('next checkup after 7 days').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('फिर जाँच के लिए 7 दिन बाद बुलाया है').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('उपकेंद्र में मिलते हैं 7 दिन बाद').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('दोबारा जाँच 7 दिन बाद').fields.followUpDate.value).toBe('2026-12-05');
  });
});

describe('Clinical BP & pregnancy months fixes', () => {
  it('supports new BP separators while keeping 3-component ranges ambiguous/invalid', () => {
    for (const phrase of [
      'BP 130 बता 90', 'BP 130 बात 90', 'BP 130 बाई 90', 'BP 130 बाये 90',
      'BP 130 ओवर 90', 'BP 130 स्लैश 90', 'BP 130 slash 90', 'BP 130 upon 90', 'BP 130-90',
    ]) {
      expect(parse(phrase).fields.bp.value, phrase).toEqual({ systolic: 130, diastolic: 90 });
    }
    expect(parse('BP 130 by 80-90').fields.bp.state).toBe('ambiguous');
    expect(parse('BP 130-140/90').fields.bp.state).toBe('ambiguous');
    expect(parse('130-140/90 BP hai').fields.bp.value).toBeNull();
  });

  it('allows safe fillers/adverbs and marks uncertainty between BP anchor and pair as ambiguous', () => {
    expect(parse('BP अभी लगभग 120/80 आया').fields.bp).toMatchObject({ value: { systolic: 120, diastolic: 80 }, state: 'needs_confirmation' });
    expect(parse('BP measured around 128/82').fields.bp).toMatchObject({ value: { systolic: 128, diastolic: 82 }, state: 'needs_confirmation' });
    expect(parse('BP शायद 120/80').fields.bp).toMatchObject({ value: null, state: 'ambiguous' });
    expect(parse('BP maybe 120/80').fields.bp).toMatchObject({ value: null, state: 'ambiguous' });
  });

  it('detects full-clause BP uncertainty cues and trailing/preceding competing readings', () => {
    expect(parse('BP 130/90 hai ya nahi').fields.bp.state).toBe('ambiguous');
    expect(parse('क्या BP 130/90 है').fields.bp.state).toBe('ambiguous');
    expect(parse('BP 130/90 हो सकता है').fields.bp.state).toBe('ambiguous');
    expect(parse('BP 130/90 hai aur 150/100 hai').fields.bp.state).toBe('ambiguous');
    expect(parse('130/90 aur 150/100 BP hai').fields.bp.state).toBe('ambiguous');
    expect(parse('130/90, 150/100 BP hai').fields.bp.state).toBe('ambiguous');
  });

  it('does not treat a trailing calendar date after BP as ambiguous', () => {
    expect(parse('BP 130/90 27 December 2026').fields.bp).toMatchObject({
      value: { systolic: 130, diastolic: 90 },
      state: 'needs_confirmation',
    });
    expect(parse('BP 130/90 27/12/2026').fields.bp).toMatchObject({
      value: { systolic: 130, diastolic: 90 },
      state: 'needs_confirmation',
    });
  });

  it('excludes non-gestation month intervals, supports ordinals, and handles uncertainty in pregnancy months', () => {
    for (const phrase of ['1 महीने बाद', '1 महीने के बाद', '2 महीने पहले', '2 months ago', 'हर 2 महीने', 'अगले महीने', 'next month']) {
      expect(parse(phrase).fields.monthsPregnant.state, phrase).toBe('missing');
    }
    expect(parse('सातवां महीना').fields.monthsPregnant).toMatchObject({ value: 7, state: 'needs_confirmation' });
    expect(parse('सातवें महीने').fields.monthsPregnant).toMatchObject({ value: 7, state: 'needs_confirmation' });
    expect(parse('7th month').fields.monthsPregnant).toMatchObject({ value: 7, state: 'needs_confirmation' });
    expect(parseTargetedField('monthsPregnant', 'सातवां', context).candidate).toMatchObject({ value: 7, state: 'needs_confirmation' });
    expect(parse('शायद 7 महीने').fields.monthsPregnant.state).toBe('ambiguous');
    expect(parse('7 महीने नहीं').fields.monthsPregnant.state).toBe('ambiguous');
    expect(parse('क्या 7 महीने हैं?').fields.monthsPregnant.state).toBe('ambiguous');
  });
});

describe('Follow-up date & addCalendarMonths fixes', () => {
  it('adds calendar months with end-of-month clamping', () => {
    expect(addCalendarMonths('2026-11-28', 1)).toBe('2026-12-28');
    expect(addCalendarMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addCalendarMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addCalendarMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addCalendarMonths('2026-02-31', 1)).toBeNull();
  });

  it('resolves month intervals, standalone next-week/month, ke baad, mein, tomorrow, commas, ordinals, and standalone ISO dates', () => {
    expect(parse('1 month baad').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('1 mahine baad').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('1 mahine ke baad').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('एक महीने बाद').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('follow-up after 1 month').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('अगले महीने').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('next month').fields.followUpDate.value).toBe('2026-12-28');
    expect(parse('अगले हफ्ते').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('agle hafte').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('next week').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('अगले हफ्ते आना').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('7 din ke baad').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('follow-up 7 din mein').fields.followUpDate.value).toBe('2026-12-05');
    expect(parse('follow-up tomorrow').fields.followUpDate.value).toBe('2026-11-29');
    expect(parse('follow-up December 20, 2026').fields.followUpDate.value).toBe('2026-12-20');
    expect(parse('follow-up 20th December 2026').fields.followUpDate.value).toBe('2026-12-20');

    const full = parse('BP 116 over 74; eight months; 2026-12-18');
    expect(full.fields.bp.value).toEqual({ systolic: 116, diastolic: 74 });
    expect(full.fields.monthsPregnant.value).toBe(8);
    expect(full.fields.followUpDate.value).toBe('2026-12-18');

    expect(parse('BP 120/80, 6 mahine, 2026-12-05 aur 2026-12-12').fields.followUpDate.state).toBe('ambiguous');
    expect(parse('DOB 2026-12-04').fields.followUpDate.state).toBe('missing');
  });
});

describe('Optional findings fixes', () => {
  it('supports expanded administration verbs and past-tense medicine administrations', () => {
    expect(parse('IFA diya tha').fields.medicinesGiven).toMatchObject({ value: ['IFA'], state: 'needs_confirmation' });
    expect(parse('TT lagaya tha').fields.medicinesGiven).toMatchObject({ value: ['TT'], state: 'needs_confirmation' });
    expect(parse('IFA nahi diya tha').fields.medicinesGiven).toMatchObject({ value: [], state: 'needs_confirmation' });
    expect(statusMap(parse('pehle IFA diya tha').fields.medicinesGiven.findings)).toEqual({ IFA: 'ambiguous' });
    expect(parse('IFA ले ली, TT लगवाई').fields.medicinesGiven.value).toEqual(['IFA', 'TT']);
  });

  it('supports na/न/ना negation, bare bhi after absent symptom, predicateCut with negative, and comma-separated current continuation', () => {
    const naBoth = parse('ना सूजन है ना बुखार');
    expect(naBoth.fields.symptoms.value).toEqual([]);
    expect(statusMap(naBoth.fields.symptoms.findings)).toEqual({ swelling: 'absent', fever: 'absent' });

    const bhiAfterAbsent = parse('bleeding nahi hai aur sir dard bhi');
    expect(statusMap(bhiAfterAbsent.fields.symptoms.findings)).toEqual({ bleeding: 'absent', headache: 'ambiguous' });
    expect(bhiAfterAbsent.fields.symptoms.state).toBe('ambiguous');

    const negBeforeConditional = parse('bleeding nahi agar dard ho to batana');
    expect(statusMap(negBeforeConditional.fields.symptoms.findings)).toEqual({ bleeding: 'absent' });
    expect(negBeforeConditional.fields.symptoms.value).toEqual([]);

    const continuedCurrent = parse('bukhaar hua tha, ab bhi hai');
    expect(statusMap(continuedCurrent.fields.symptoms.findings)).toEqual({ fever: 'present' });
    expect(continuedCurrent.fields.symptoms.value).toEqual(['fever']);

    expect(statusMap(parse('pehle bleeding hui thi, ab nahi hai').fields.symptoms.findings)).toEqual({ bleeding: 'ambiguous' });
    expect(statusMap(parse('sir dard tha, ab nahi hai').fields.symptoms.findings)).toEqual({ headache: 'ambiguous' });
  });

  it('supports expanded general medicine and symptom absence phrases', () => {
    for (const phrase of ['no medicine given', 'no medicine', 'koi dawai nahi di', 'कोई दवाई नहीं दी', 'कोई दवा नहीं मिली']) {
      expect(parse(phrase).fields.medicinesGiven, phrase).toMatchObject({ value: [], state: 'needs_confirmation' });
    }
    for (const phrase of ['no symptom', 'koi dikkat nahi', 'कोई दिक्कत नहीं']) {
      expect(parse(phrase).fields.symptoms, phrase).toMatchObject({ value: [], state: 'needs_confirmation' });
    }
  });
});

describe('Residual notes cleanup', () => {
  it('cleans orphaned copulas, conjunctions, and punctuation without dropping genuine unparsed notes', () => {
    expect(parse('BP 130/90 hai aur 7 mahine hai aur bleeding nahi hai').notes).toBe('');
    expect(parse('सात महीने, बीपी १३०/९०, एक हफ्ते बाद').notes).toBe('');
    expect(parse('BP 130/90, Sunita Mahesh, aur 7 mahine').notes).toBe('Sunita Mahesh');
    expect(parse('BP 130/90 aur Sunita bimar hai').notes).toBe('Sunita bimar hai');
    expect(parse('Sunita aur Ramesh, BP 130/90').notes).toBe('Sunita aur Ramesh');
    expect(parse('BP 128/82, अज्ञात स्थानीय बोली, xyz foobar 37').notes).toBe('अज्ञात स्थानीय बोली, xyz foobar 37');
  });
});
