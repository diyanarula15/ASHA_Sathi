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
const DEVANAGARI_ENGLISH_NUMBERS: Readonly<Record<string, string>> = Object.freeze({
  जीरो: 'zero',
  वन: 'one',
  टू: 'two',
  थ्री: 'three',
  फोर: 'four',
  फाइव: 'five',
  सिक्स: 'six',
  सेवन: 'seven',
  सेवेन: 'seven',
  एट: 'eight',
  एइट: 'eight',
  नाइन: 'nine',
  टेन: 'ten',
  इलेवन: 'eleven',
  इलेवेन: 'eleven',
  ट्वेल्व: 'twelve',
  ट्वेलव: 'twelve',
  थर्टीन: 'thirteen',
  फोर्टीन: 'fourteen',
  फिफ्टीन: 'fifteen',
  सिक्सटीन: 'sixteen',
  सेवंटीन: 'seventeen',
  सेवेंटीन: 'seventeen',
  एटीन: 'eighteen',
  एटटीन: 'eighteen',
  नाइंटीन: 'nineteen',
  नाइनटीन: 'nineteen',
  ट्वेंटी: 'twenty',
  ट्वेन्टी: 'twenty',
  थर्टी: 'thirty',
  फोर्टी: 'forty',
  फॉर्टी: 'forty',
  फिफ्टी: 'fifty',
  सिक्स्टी: 'sixty',
  सेवेंटी: 'seventy',
  सेवंटी: 'seventy',
  एटी: 'eighty',
  एट्टी: 'eighty',
  नाइंटी: 'ninety',
  नाइन्टी: 'ninety',
  हंड्रेड: 'hundred',
  हंड्रड: 'hundred',
  हन्ड्रेड: 'hundred',
  हंडरेड: 'hundred',
  एंड: 'and',
  एण्ड: 'and',
});
const DEVANAGARI_TO_ENGLISH = new Map<string, string>(
  Object.entries(DEVANAGARI_ENGLISH_NUMBERS).map(([k, v]) => [normalizeText(k), v]),
);
for (const [deva, eng] of DEVANAGARI_TO_ENGLISH.entries()) {
  const smallVal = englishSmall.indexOf(eng);
  if (smallVal >= 0) {
    register(deva, smallVal);
    continue;
  }
  const tensVal = englishTens.indexOf(eng);
  if (tensVal >= 2) register(deva, tensVal * 10);
}

function canonicalEnglishWord(token: string): string {
  return DEVANAGARI_TO_ENGLISH.get(token) ?? token;
}

function englishNumber(tokens: readonly string[], allowBareHundred = false): number | null {
  const mapped = tokens.map(canonicalEnglishWord);
  const words = mapped.filter((token, index) => token !== '-' || !mapped[index - 1]?.match(/^[a-z]+$/) || !mapped[index + 1]?.match(/^[a-z]+$/));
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
  if (hundred === 0) {
    const tail = words.slice(words[1] === 'and' ? 2 : 1);
    if (!tail.length) return allowBareHundred ? 100 : null;
    const remainder = belowHundred(tail);
    return remainder !== null && remainder >= 1 && remainder <= 99 ? 100 + remainder : null;
  }
  if (hundred !== 1) return null;
  const multiplier = englishSmall.indexOf(words[0]!);
  if (multiplier < 1 || multiplier > 9) return null;
  const tail = words.slice(words[2] === 'and' ? 3 : 2);
  const remainder = tail.length ? belowHundred(tail) : 0;
  return remainder === null ? null : multiplier * 100 + remainder;
}

const HUNDREDS = new Set(['sau', 'sow', normalizeText('सौ')]);
const HUNDRED_CONJUNCTIONS = new Set(['aur', 'and', normalizeText('और')]);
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
  const rawTail = tokens.slice(scale + 1);
  const tail = rawTail.length > 1 && HUNDRED_CONJUNCTIONS.has(rawTail[0]!) ? rawTail.slice(1) : rawTail;
  const remainder = tail.length === 0 ? 0 : tail.length === 1 ? atom(tail[0]!) : null;
  if (remainder === null || !Number.isInteger(remainder) || remainder < 0 || remainder > 99) return null;
  return multiplier * 100 + remainder;
}

/** Conventional English BP shorthand only in a BP component, never a general age/dose. */
export function parseBPNumber(input: string): NumberParseResult {
  const exact = parseNumber(input);
  if (exact.status !== 'unrecognized') return exact;
  const words = normalizeText(input).split(' ').map(canonicalEnglishWord);
  const bareHundred = englishNumber(words, true);
  if (bareHundred !== null) return { status: 'parsed', value: bareHundred };
  const hundreds = words[0] === 'one' ? 100 : words[0] === 'two' ? 200 : null;
  if (hundreds === null) return exact;
  if (words.length === 3 && (words[1] === 'oh' || words[1] === 'o' || words[1] === 'zero')) {
    const unit = englishSmall.indexOf(words[2]!);
    if (unit >= 1 && unit <= 9) return { status: 'parsed', value: hundreds + unit };
  }
  const rest = englishNumber(words.slice(1));
  return rest !== null && rest >= 1 && rest <= 99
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

const ORDINAL_VALUES = new Map<string, number>();
function registerOrdinal(words: readonly string[], value: number): void {
  for (const word of words) ORDINAL_VALUES.set(normalizeText(word), value);
}

registerOrdinal(['पहला', 'पहली', 'पहले', 'pehla', 'pehli', 'pehle', 'pahla', 'pahli', 'pahle', 'first'], 1);
registerOrdinal(['दूसरा', 'दूसरी', 'दूसरे', 'doosra', 'doosri', 'doosre', 'dusra', 'dusri', 'dusre', 'second'], 2);
registerOrdinal(['तीसरा', 'तीसरी', 'तीसरे', 'teesra', 'teesri', 'teesre', 'tisra', 'tisri', 'tisre', 'third'], 3);
registerOrdinal(['चौथा', 'चौथी', 'चौथे', 'chautha', 'chauthi', 'chauthe', 'fourth'], 4);
registerOrdinal(['पांचवां', 'पांचवीं', 'पांचवें', 'पांचवा', 'पांचवी', 'पांचवे', 'paanchva', 'paanchvi', 'paanchve', 'paanchwa', 'paanchwi', 'paanchwe', 'panchva', 'panchvi', 'panchve', 'panchwa', 'panchwi', 'panchwe', 'fifth'], 5);
registerOrdinal(['छठा', 'छठी', 'छठे', 'छठवां', 'छठवीं', 'छठवें', 'छटवां', 'छटवीं', 'छटवें', 'chhatha', 'chhathi', 'chhathe', 'chhatwa', 'chhathwa', 'sixth'], 6);
registerOrdinal(['सातवां', 'सातवीं', 'सातवें', 'सातवा', 'सातवी', 'सातवे', 'saatva', 'saatvi', 'saatve', 'saatwa', 'saatwi', 'saatwe', 'satva', 'satwa', 'satve', 'satvi', 'seventh'], 7);
registerOrdinal(['आठवां', 'आठवीं', 'आठवें', 'आठवा', 'आठवी', 'आठवे', 'aathva', 'aathvi', 'aathve', 'aathwa', 'aathwi', 'aathwe', 'athva', 'athwa', 'athve', 'athvi', 'eighth'], 8);
registerOrdinal(['नौवां', 'नौवीं', 'नौवें', 'नौवा', 'नौवी', 'नौवे', 'नवां', 'नवीं', 'नवें', 'nauva', 'nauvi', 'nauve', 'nauwa', 'nauwi', 'nauwe', 'ninth'], 9);
registerOrdinal(['दसवां', 'दसवीं', 'दसवें', 'दसवा', 'दसवी', 'दसवे', 'dasva', 'dasvi', 'dasve', 'daswa', 'daswi', 'daswe', 'tenth'], 10);
registerOrdinal(['eleventh'], 11);
registerOrdinal(['twelfth'], 12);
registerOrdinal(['thirteenth'], 13);
registerOrdinal(['fourteenth'], 14);
registerOrdinal(['fifteenth'], 15);
registerOrdinal(['sixteenth'], 16);
registerOrdinal(['seventeenth'], 17);
registerOrdinal(['eighteenth'], 18);
registerOrdinal(['nineteenth'], 19);
registerOrdinal(['twentieth'], 20);
registerOrdinal(['twenty first', 'twenty-first'], 21);
registerOrdinal(['twenty second', 'twenty-second'], 22);
registerOrdinal(['twenty third', 'twenty-third'], 23);
registerOrdinal(['twenty fourth', 'twenty-fourth'], 24);
registerOrdinal(['twenty fifth', 'twenty-fifth'], 25);
registerOrdinal(['twenty sixth', 'twenty-sixth'], 26);
registerOrdinal(['twenty seventh', 'twenty-seventh'], 27);
registerOrdinal(['twenty eighth', 'twenty-eighth'], 28);
registerOrdinal(['twenty ninth', 'twenty-ninth'], 29);
registerOrdinal(['thirtieth'], 30);
registerOrdinal(['thirty first', 'thirty-first'], 31);

function parseOrdinalExact(text: string): number | null {
  const mapped = ORDINAL_VALUES.get(text);
  if (mapped !== undefined) return mapped;
  const numeric = /^(\d+)\s?(st|nd|rd|th)$/.exec(text);
  if (!numeric) return null;
  const value = Number(numeric[1]);
  const suffix = numeric[2];
  if (!Number.isSafeInteger(value) || value < 1 || value > 31) return null;
  const mod100 = value % 100;
  const expected = mod100 >= 11 && mod100 <= 13 ? 'th'
    : value % 10 === 1 ? 'st'
      : value % 10 === 2 ? 'nd'
        : value % 10 === 3 ? 'rd'
          : 'th';
  return suffix === expected ? value : null;
}

const OR_SPLITTER = / (?:ya phir|ya|or|या फिर|या|अथवा) /u;

/** Parses Hindi and English ordinals (1..10 in Hindi, first..thirty-first / 1st..31st in English). */
export function parseOrdinal(input: string): NumberParseResult {
  const text = normalizeText(input);
  if (!text) return { status: 'unrecognized', input };
  const parts = text.split(OR_SPLITTER);
  if (parts.length > 1 && parts.every((part) => parseOrdinalExact(part) !== null)) {
    return { status: 'ambiguous', input };
  }
  const value = parseOrdinalExact(text);
  return value === null ? { status: 'unrecognized', input } : { status: 'parsed', value };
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
  const parts = text.split(OR_SPLITTER);
  if (parts.length > 1 && parts.every((part) => parseExact(part) !== null)) {
    return { status: 'ambiguous', input };
  }
  if ((valuesByWord.get(text)?.size ?? 0) > 1) return { status: 'ambiguous', input };
  const value = parseExact(text);
  return value === null ? { status: 'unrecognized', input } : { status: 'parsed', value };
}
