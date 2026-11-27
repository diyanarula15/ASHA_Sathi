import { describe, expect, it } from 'vitest';
import { HINDI_NUMBER_WORDS, ROMAN_NUMBER_ALIASES } from '../../src/domain/language/lexicon';
import { normalizeText, normalizeTranscript } from '../../src/domain/language/normalize';
import { parseNumber } from '../../src/domain/language/numbers';
import { formatBPReadback, formatDateReadback, formatMonthsReadback, numberToHindiWords } from '../../src/domain/language/numberToWords';
import { BP_ANCHORS, MEDICINE_ALIASES, MONTH_UNITS, SYMPTOM_ALIASES } from '../../src/domain/language/aliases';

describe('Unicode normalization and original evidence mapping (U02/U25)', () => {
  it('normalizes digits/case/punctuation while retaining original token offsets', () => {
    const original = '  बीपी　१३०／९०，  IFA\u00a0नहीं दिया।';
    const normalized = normalizeTranscript(original);
    expect(normalized.original).toBe(original);
    expect(normalized.text).toBe('बीपी 130 / 90 , ifa नहीं दिया .');
    expect(normalized.tokens.filter(({ text }) => ['130', '90', 'ifa', 'नहीं'].includes(text)).map((token) => original.slice(token.start, token.end))).toEqual(['१३०', '९०', 'IFA', 'नहीं']);
    expect(normalizeText(normalized.text)).toBe(normalized.text);
  });

  it('preserves signs, fractions, unknown expressions and negation', () => {
    const input = 'BP −१३० ⁄ ९०; ७.५ महिने, 251, unknown-x नहीं';
    const result = normalizeTranscript(input);
    expect(result.tokens.map(({ text }) => text)).toEqual(['bp', '-130', '/', '90', ';', '7.5', 'महिने', ',', '251', ',', 'unknown', '-', 'x', 'नहीं']);
    expect(result.tokens.find(({ text }) => text === '7.5')).toMatchObject({ start: input.indexOf('७.५'), end: input.indexOf('७.५') + 3 });
    expect(normalizeText(result.text)).toBe(result.text);
  });

  it('maps normalization expansions and emoji to complete original spans', () => {
    const original = '😀 ＢＰ １３０';
    const normalized = normalizeTranscript(original);
    expect(normalized.text).toBe('😀 bp 130');
    expect(normalized.tokens.map(({ start, end }) => original.slice(start, end))).toEqual(['😀', 'ＢＰ', '１３０']);
    expect(normalizeText('क़')).toBe(normalizeText('क़'));
    expect(normalizeText('2026-12-04')).toBe('2026 - 12 - 04');
  });
});

describe('deterministic Hindi number parsing (U02/U03/U26)', () => {
  it.each([
    ['saat', 7], ['सात', 7], ['७', 7], ['untees', 29], ['sattais', 27],
    ['ek sau iktalis', 141], ['एक सौ तीस', 130], ['nabbe', 90],
    ['do sau pachaas', 250], ['दो सौ 50', 250], ['1 सौ तीस', 130],
    ['सौ बीस', 120], ['दो हज़ार छब्बीस', 2026], ['दो हजार 26', 2026],
    ['+130', 130], ['251', 251], ['-1', -1], ['7.5', 7.5], ['७.५', 7.5], ['.5', 0.5],
  ])('parses %s exactly as %s without clinical correction', (input, expected) => {
    expect(parseNumber(String(input))).toEqual({ status: 'parsed', value: expected });
  });

  it('contains all independently indexed irregular forms from zero through 100', () => {
    expect(HINDI_NUMBER_WORDS).toHaveLength(101);
    expect(ROMAN_NUMBER_ALIASES).toHaveLength(101);
    for (let value = 0; value <= 100; value += 1) {
      expect(parseNumber(HINDI_NUMBER_WORDS[value]!)).toEqual({ status: 'parsed', value });
      for (const alias of ROMAN_NUMBER_ALIASES[value]!.split(' ')) {
        expect(parseNumber(alias)).toEqual({ status: 'parsed', value });
      }
    }
  });

  it('keeps externally reviewed irregular values independent of lexicon enumeration', () => {
    for (const [input, value] of [
      ['उनतालीस', 39], ['इकतालीस', 41], ['अड़तालीस', 48], ['अट्ठावन', 58],
      ['उनसठ', 59], ['उनहत्तर', 69], ['उन्नासी', 79], ['इक्यानवे', 91],
      ['सत्तानवे', 97], ['अट्ठानवे', 98], ['निन्यानवे', 99],
      ['chaunsath', 64], ['chhihattar', 76], ['ikyaanve', 91],
    ] as const) {
      expect(parseNumber(input)).toEqual({ status: 'parsed', value });
    }
  });

  it.each(['saat aath', 'eightyish', 'ek sau ek sau', '0 sau', 'das sau', 'ek sau 100', '130 by 90', '', 'NaN', 'Infinity', '9007199254740993', '130.000000000000000001', '99.99999999999999999'])('does not guess or round %s', (input) => {
    expect(parseNumber(input)).toEqual({ status: 'unrecognized', input });
  });

  it('reports competing number alternatives explicitly', () => {
    expect(parseNumber('saat ya aath')).toEqual({ status: 'ambiguous', input: 'saat ya aath' });
    expect(parseNumber('७ या ८')).toEqual({ status: 'ambiguous', input: '७ या ८' });
  });
});

describe('Hindi read-back (U28)', () => {
  it('generates required BP and month phrases without relying on digit pronunciation', () => {
    expect(formatBPReadback({ systolic: 130, diastolic: 90 })).toBe('एक सौ तीस बाय नब्बे');
    expect(formatBPReadback({ systolic: 120, diastolic: 80 })).toBe('एक सौ बीस बाय अस्सी');
    expect(formatBPReadback({ systolic: 70, diastolic: 40 })).toBe('सत्तर बाय चालीस');
    expect(formatBPReadback({ systolic: 250, diastolic: 150 })).toBe('दो सौ पचास बाय एक सौ पचास');
    expect(formatMonthsReadback(7)).toBe('सात महीने');
  });

  it('round-trips every supported clinical number and representative full years', () => {
    for (let value = 0; value <= 250; value += 1) {
      expect(parseNumber(numberToHindiWords(value))).toEqual({ status: 'parsed', value });
    }
    for (const value of [999, 1000, 1900, 2026, 2027, 9999]) {
      expect(parseNumber(numberToHindiWords(value))).toEqual({ status: 'parsed', value });
    }
  });

  it('communicates exact calendar day/month/year and rejects rolled dates', () => {
    expect(formatDateReadback('2026-12-04')).toBe('चार दिसंबर दो हज़ार छब्बीस');
    expect(formatDateReadback('2028-02-29')).toBe('उनतीस फ़रवरी दो हज़ार अट्ठाईस');
    expect(formatDateReadback('0099-01-01')).toBe('एक जनवरी निन्यानवे');
    expect(() => formatDateReadback('2026-02-31')).toThrow(RangeError);
    expect(() => formatDateReadback('2026-13-04')).toThrow(RangeError);
    expect(() => formatDateReadback('2026-12-04T00:00:00Z')).toThrow(RangeError);
  });

  it.each([-1, 1.5, 10_000, Number.NaN, Infinity])('never approximates an unsupported read-back input %s', (value) => {
    expect(() => numberToHindiWords(value)).toThrow(RangeError);
  });
});

describe('bounded medical vocabulary', () => {
  it('provides documented aliases without matching medicine substrings', () => {
    expect(SYMPTOM_ALIASES.swelling).toEqual(expect.arrayContaining(['soojan', 'sujan', 'सूजन']));
    expect(SYMPTOM_ALIASES.fever).toContain('tav');
    expect(SYMPTOM_ALIASES.headache).toContain('matho dukhe');
    expect(SYMPTOM_ALIASES.blurred_vision).toContain('aankhon ke aage dhundhla');
    expect(BP_ANCHORS).toContain('बीपी');
    expect(MONTH_UNITS).toEqual(expect.arrayContaining(['mahine', 'mahino', 'महीने', 'months']));
    const tokens = normalizeTranscript('better TT दिया').tokens;
    expect(tokens.filter(({ text }) => MEDICINE_ALIASES.TT.includes(text))).toHaveLength(1);
    expect(Object.isFrozen(SYMPTOM_ALIASES)).toBe(true);
    expect(Object.isFrozen(SYMPTOM_ALIASES.headache)).toBe(true);
  });
});
