import { normalizeTranscript, type NormalizedText, type NormalizedToken } from './normalize';

// Exact letter sequences only. No fuzzy repair of omitted words or clinical numbers.
const abbreviations = [
  { text: 'bp', forms: ['b p', 'बी पी'] },
  { text: 'ifa', forms: ['i f a', 'आई एफ ए', 'आई एफ़ ए', 'आई एफए'] },
  { text: 'tt', forms: ['t t', 'टी टी'] },
].flatMap(({ text, forms }) => forms.map((form) => ({
  text, parts: normalizeTranscript(form).tokens.map((token) => token.text),
})));

/** Matching representation with every token still mapped to ORIGINAL UTF-16 offsets. */
export function normalizeMedicalTranscript(original: string): NormalizedText {
  const normalized = normalizeTranscript(original);
  const tokens: NormalizedToken[] = [];
  for (let index = 0; index < normalized.tokens.length;) {
    let match: NormalizedToken | null = null;
    let next = index + 1;
    for (const abbreviation of abbreviations) {
      let cursor = index;
      let matches = true;
      for (let part = 0; part < abbreviation.parts.length; part += 1) {
        if (normalized.tokens[cursor]?.text !== abbreviation.parts[part]) { matches = false; break; }
        cursor += 1;
        if (normalized.tokens[cursor]?.text === '.') cursor += 1;
      }
      if (matches) {
        match = { text: abbreviation.text, start: normalized.tokens[index]!.start, end: normalized.tokens[cursor - 1]!.end };
        next = cursor;
        break;
      }
    }
    tokens.push(match ?? normalized.tokens[index]!);
    index = next;
  }
  return { original, text: tokens.map(({ text }) => text).join(' '), tokens };
}
