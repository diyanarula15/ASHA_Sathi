/**
 * Deterministic Devanagari -> Phonetic Roman transliterator and Hinglish phonetic folder.
 *
 * Unifies Devanagari Hindi, Roman Hinglish spelling variants (`kyun`/`kyon`, `bhatta`/`bhata`,
 * `tarikh`/`tareekh`, `mulakat`/`mulaqat`), and loanwords (`क्लेम`/`claim`, `स्क्रीन`/`screen`)
 * into a shared canonical phonetic representation so cross-script training generalizes cleanly.
 */

const DEVANAGARI_RE = /[\u0900-\u097F]/;

const CONSONANTS: Readonly<Record<string, string>> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h',
  ड़: 'd', ढ़: 'dh',
  क़: 'k', ख़: 'kh', ग़: 'g', ज़: 'j', फ़: 'f',
};

const INDEP_VOWELS: Readonly<Record<string, string>> = {
  अ: 'a', आ: 'aa', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u',
  ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ॲ: 'e',
};

const MATRAS: Readonly<Record<string, string>> = {
  '\u093E': 'a',  // ा
  '\u093F': 'i',  // ि
  '\u0940': 'i',  // ी
  '\u0941': 'u',  // ु
  '\u0942': 'u',  // ू
  '\u0943': 'ri', // ृ
  '\u0945': 'e',  // ॅ
  '\u0947': 'e',  // े
  '\u0948': 'ai', // ै
  '\u0949': 'o',  // ॉ
  '\u094B': 'o',  // ो
  '\u094C': 'au', // ौ
};

const HALANT = '\u094D';
const NUKTA = '\u093C';
const ANUSVARA = '\u0902';
const CHANDRABINDU = '\u0901';
const VISARGA = '\u0903';

function isConsonant(ch: string | undefined): boolean {
  return ch !== undefined && Object.prototype.hasOwnProperty.call(CONSONANTS, ch);
}

function isMatra(ch: string | undefined): boolean {
  return ch !== undefined && Object.prototype.hasOwnProperty.call(MATRAS, ch);
}

function isVowelChar(ch: string | undefined): boolean {
  return ch !== undefined && (Object.prototype.hasOwnProperty.call(INDEP_VOWELS, ch) || isMatra(ch));
}

/**
 * Transliterates a single Devanagari token to phonetic Roman Hindi with standard
 * Hindi final and medial schwa-deletion rules (e.g. `कमला` -> `kamla`, `गलती` -> `galti`).
 */
export function transliterateDevanagariWord(word: string): string {
  if (!DEVANAGARI_RE.test(word)) return word;

  const chars = Array.from(word);
  let out = '';
  let prevEndedWithVowel = false;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;

    if (isConsonant(ch)) {
      let base = CONSONANTS[ch]!;
      // Handle decomposed nukta after consonant
      if (chars[i + 1] === NUKTA) {
        if (ch === 'फ') base = 'f';
        else if (ch === 'ज') base = 'j';
        else if (ch === 'क') base = 'k';
        else if (ch === 'ख') base = 'kh';
        else if (ch === 'ग') base = 'g';
        else if (ch === 'ड') base = 'd';
        else if (ch === 'ढ') base = 'dh';
        i += 1;
      }

      const next = chars[i + 1];
      if (next === HALANT) {
        out += base;
        prevEndedWithVowel = false;
        i += 1;
        continue;
      }
      if (isMatra(next)) {
        out += base + MATRAS[next!]!;
        prevEndedWithVowel = true;
        i += 1;
        continue;
      }

      // Bare consonant: decide whether to keep inherent schwa 'a'
      const isLast = i === chars.length - 1;
      const followedByAnusvaraOnly = (
        (next === ANUSVARA || next === CHANDRABINDU) && i + 1 === chars.length - 1
      );
      const nextIsConsWithMatra = (
        isConsonant(next)
        && (isMatra(chars[i + 2]) || (chars[i + 2] === NUKTA && isMatra(chars[i + 3])))
      );

      // Delete word-final schwa (except 1-letter words) and Hindi medial schwa (VC_CV)
      const deleteSchwa = (isLast && out.length > 0)
        || (prevEndedWithVowel && nextIsConsWithMatra && !followedByAnusvaraOnly);

      if (deleteSchwa) {
        out += base;
        prevEndedWithVowel = false;
      } else {
        out += `${base}a`;
        prevEndedWithVowel = true;
      }
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(INDEP_VOWELS, ch)) {
      out += INDEP_VOWELS[ch]!;
      prevEndedWithVowel = true;
      continue;
    }

    if (ch === ANUSVARA || ch === CHANDRABINDU) {
      out += 'n';
      prevEndedWithVowel = false;
      continue;
    }
    if (ch === VISARGA) {
      out += 'h';
      prevEndedWithVowel = false;
      continue;
    }
    if (ch === NUKTA || ch === HALANT) {
      continue;
    }
    if (isVowelChar(ch)) {
      out += MATRAS[ch] ?? '';
      prevEndedWithVowel = true;
      continue;
    }

    out += ch;
    prevEndedWithVowel = false;
  }

  return out;
}

const PHONETIC_LEXICON_ALIASES: Readonly<Record<string, string>> = {
  kyun: 'kyon',
  kion: 'kyon',
  qyun: 'kyon',
  nahin: 'nahi',
  naheen: 'nahi',
  mein: 'me',
  main: 'me',
  hain: 'he',
  hai: 'he',
  ho: 'ho',
  followup: 'foloap',
  follow: 'folo',
  record: 'rikord',
  records: 'rikord',
  report: 'riport',
  reports: 'riport',
  checkup: 'chekap',
  checkups: 'chekap',
  visit: 'vijit',
  visits: 'vijit',
};

/**
 * Collapses Roman Hinglish orthographic variation into a canonical phonetic form.
 */
export function foldHinglishPhonetic(word: string): string {
  const raw = transliterateDevanagariWord(word).toLowerCase().trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) return raw;

  const direct = PHONETIC_LEXICON_ALIASES[raw];
  if (direct) return direct;

  let s = raw
    // English/Hinglish consonant clusters & phonetic equivalences
    .replace(/ck/g, 'k')
    .replace(/c(?![heiy])/g, 'k')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/chh/g, 'ch')
    .replace(/q/g, 'k')
    .replace(/z/g, 'j')
    .replace(/w/g, 'v')
    // Long vowels & diphthongs
    .replace(/aa+/g, 'a')
    .replace(/ee+/g, 'i')
    .replace(/ii+/g, 'i')
    .replace(/oo+/g, 'u')
    .replace(/uu+/g, 'u')
    .replace(/ai|ae|ei|ey/g, 'e')
    .replace(/au|ou|ow/g, 'o')
    // Collapse doubled consonants (`bhatta` -> `bhata`, `dikkhat` -> `dikhat`)
    .replace(/([bcdfghjklmnpqrstvxz])\1+/g, '$1');

  // Drop weak trailing 'h' after a vowel (`subah` -> `suba`, `saptah` -> `sapta`)
  if (s.length > 3 && /[aeiou]h$/.test(s)) {
    s = s.slice(0, -1);
  }

  return PHONETIC_LEXICON_ALIASES[s] ?? s;
}

/** Converts normalized tokens into their parallel canonical phonetic Roman tokens. */
export function toPhoneticTokens(tokens: readonly string[]): string[] {
  const out: string[] = [];
  for (const tok of tokens) {
    const folded = foldHinglishPhonetic(tok);
    if (folded) out.push(folded);
  }
  return out;
}
