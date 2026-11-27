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
  const scale = tokens.findIndex((token) => HUNDREDS.has(token));
  if (scale < 0 || scale > 1 || tokens.slice(scale + 1).some((token) => HUNDREDS.has(token))) return null;
  const multiplier = scale === 0 ? 1 : atom(tokens[0]!);
  if (multiplier === null || !Number.isInteger(multiplier) || multiplier < 1 || multiplier > 9) return null;
  const tail = tokens.slice(scale + 1);
  const remainder = tail.length === 0 ? 0 : tail.length === 1 ? atom(tail[0]!) : null;
  if (remainder === null || !Number.isInteger(remainder) || remainder < 0 || remainder > 99) return null;
  return multiplier * 100 + remainder;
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
