import { DEVANAGARI_NUMBER_ALIASES, HINDI_NUMBER_WORDS, ROMAN_NUMBER_ALIASES } from './lexicon';
import { normalizeText } from './normalize';

export type NumberParseResult =
  | { status: 'parsed'; value: number }
  | { status: 'unrecognized' | 'ambiguous'; input: string };

const valuesByWord = new Map<string, Set<number>>();
function register(word: string, value: number): void {
  const key = normalizeText(word);
  const values = valuesByWord.get(key) ?? new Set<number>();
  values.add(value);
  valuesByWord.set(key, values);
}

HINDI_NUMBER_WORDS.forEach((word, value) => register(word, value));
ROMAN_NUMBER_ALIASES.forEach((aliases, value) => aliases.split(' ').forEach((alias) => register(alias, value)));
Object.entries(DEVANAGARI_NUMBER_ALIASES).forEach(([value, aliases]) => {
  aliases.forEach((alias) => register(alias, Number(value)));
});
const englishSmall = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const englishTens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
englishSmall.forEach((word, value) => register(word, value));
englishTens.forEach((word, value) => { if (word) register(word, value * 10); });

function englishNumber(tokens: readonly string[]): number | null {
  const words = tokens.filter((token, index) => token !== '-' || !tokens[index - 1]?.match(/^[a-z]+$/) || !tokens[index + 1]?.match(/^[a-z]+$/));
  const belowHundred = (parts: readonly string[]): number | null => {
    if (parts.length === 1) {
      const small = englishSmall.indexOf(parts[0]!);
      if (small >= 0) return small;
      const tens = englishTens.indexOf(parts[0]!);
      return tens >= 2 ? tens * 10 : null;
    }
    if (parts.length !== 2) return null;
    const tens = englishTens.indexOf(parts[0]!);
    const units = englishSmall.indexOf(parts[1]!);
    return tens >= 2 && units > 0 && units < 10 ? tens * 10 + units : null;
  };
  const hundred = words.indexOf('hundred');
  if (hundred < 0) return belowHundred(words);
  if (hundred !== 1) return null;
  const multiplier = englishSmall.indexOf(words[0]!);
  if (multiplier < 1 || multiplier > 9) return null;
  const tail = words.slice(words[2] === 'and' ? 3 : 2);
  const remainder = tail.length ? belowHundred(tail) : 0;
  return remainder === null ? null : multiplier * 100 + remainder;
}

const HUNDREDS = new Set(['sau', 'sow', normalizeText('सौ')]);
const THOUSANDS = new Set(['hazar', 'hazaar', 'hajaar', 'hajar', normalizeText('हज़ार'), normalizeText('हजार')]);

function atom(text: string): number | null {
  if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) {
    const value = Number(text);
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return null;
    // Do not turn a tiny nonzero fraction into an accepted integer through
    // JavaScript floating-point rounding or underflow.
    if (Number.isInteger(value) && /\.\d*[1-9]/.test(text)) return null;
    return value;
  }
  const values = valuesByWord.get(text);
  return values?.size === 1 ? values.values().next().value ?? null : null;
}

function belowThousand(tokens: readonly string[]): number | null {
  if (tokens.length === 1) return atom(tokens[0]!);
  const english = englishNumber(tokens);
  if (english !== null) return english;
  const scale = tokens.findIndex((token) => HUNDREDS.has(token));
  if (scale < 0 || scale > 1 || tokens.slice(scale + 1).some((token) => HUNDREDS.has(token))) return null;
  const multiplier = scale === 0 ? 1 : atom(tokens[0]!);
  if (multiplier === null || !Number.isInteger(multiplier) || multiplier < 1 || multiplier > 9) return null;
  const tail = tokens.slice(scale + 1);
  const remainder = tail.length === 0 ? 0 : tail.length === 1 ? atom(tail[0]!) : null;
  if (remainder === null || !Number.isInteger(remainder) || remainder < 0 || remainder > 99) return null;
  return multiplier * 100 + remainder;
}

/** Conventional English BP shorthand only in a BP component, never a general age/dose. */
export function parseBPNumber(input: string): NumberParseResult {
  const exact = parseNumber(input);
  if (exact.status !== 'unrecognized') return exact;
  const words = normalizeText(input).split(' ');
  const hundreds = words[0] === 'one' ? 100 : words[0] === 'two' ? 200 : null;
  const rest = englishNumber(words.slice(1));
  return hundreds !== null && rest !== null && rest >= 20 && rest <= 99
    ? { status: 'parsed', value: hundreds + rest } : exact;
}

function parseExact(text: string): number | null {
  const tokens = text.split(' ');
  const scale = tokens.findIndex((token) => THOUSANDS.has(token));
  if (scale < 0) return belowThousand(tokens);
  if (scale > 1 || tokens.slice(scale + 1).some((token) => THOUSANDS.has(token))) return null;
  const multiplier = scale === 0 ? 1 : atom(tokens[0]!);
  if (multiplier === null || !Number.isInteger(multiplier) || multiplier < 1 || multiplier > 9) return null;
  const remainderTokens = tokens.slice(scale + 1);
  const remainder = remainderTokens.length === 0 ? 0 : belowThousand(remainderTokens);
  if (remainder === null || !Number.isInteger(remainder) || remainder < 0 || remainder > 999) return null;
  return multiplier * 1000 + remainder;
}

/**
 * Exact number parsing; clinical ranges are applied by field validators.
 * Word compositions support 0–9999 for calendar years as well as clinical input.
 * Finite numeric literals retain their actual value, including invalid fractions
 * and out-of-range readings, instead of being rounded or clamped.
 */
export function parseNumber(input: string): NumberParseResult {
  const text = normalizeText(input);
  if (!text) return { status: 'unrecognized', input };
  const parts = text.split(/ (?:ya|or|या) /u);
  if (parts.length > 1 && parts.every((part) => parseExact(part) !== null)) {
    return { status: 'ambiguous', input };
  }
  if ((valuesByWord.get(text)?.size ?? 0) > 1) return { status: 'ambiguous', input };
  const value = parseExact(text);
  return value === null ? { status: 'unrecognized', input } : { status: 'parsed', value };
}
