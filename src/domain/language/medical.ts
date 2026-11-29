import { normalizeTranscript, type NormalizedText, type NormalizedToken } from './normalize';

// Exact letter sequences only. No fuzzy repair of omitted words or clinical numbers.
const abbreviations = [
  { text: 'bp', forms: ['b p', 'बी पी', 'बीपी'] },
  { text: 'ifa', forms: ['i f a', 'आई एफ ए', 'आई एफ़ ए', 'आई एफए', 'आईएफए', 'आईएफ़ए'] },
  { text: 'tt', forms: ['t t', 'टी टी', 'टीटी'] },
].flatMap(({ text, forms }) => forms.map((form) => ({
  text, parts: normalizeTranscript(form).tokens.map((token) => token.text),
})));

const HINDI_MULTIPLIERS = new Set(['एक', 'दो', 'तीन', 'चार', 'पांच', 'छह', 'छः', 'छै', 'छे', 'सात', 'आठ', 'नौ']);
const FUSED_HUNDRED_PATTERN = /^(एक|दो|तीन|चार|पांच|छह|छः|छै|छे|सात|आठ|नौ)(?:सौ|सो)$/;
const DIGIT_TOKEN = /^[0-9]+$/;

/** Matching representation with every token still mapped to ORIGINAL UTF-16 offsets. */
export function normalizeMedicalTranscript(original: string): NormalizedText {
  const normalized = normalizeTranscript(original);
  const tokens: NormalizedToken[] = [];
  for (let index = 0; index < normalized.tokens.length;) {
    let match: NormalizedToken | null = null;
    let next = index + 1;
    const prevText = tokens[tokens.length - 1]?.text ?? '';
    for (const abbreviation of abbreviations) {
      let cursor = index;
      let matches = true;
      let trailingDotEnd = -1;
      for (let part = 0; part < abbreviation.parts.length; part += 1) {
        if (normalized.tokens[cursor]?.text !== abbreviation.parts[part]) { matches = false; break; }
        const partEnd = normalized.tokens[cursor]!.end;
        cursor += 1;
        if (abbreviation.parts.length > 1 && normalized.tokens[cursor]?.text === '.') {
          if (part < abbreviation.parts.length - 1) {
            cursor += 1;
          } else if (!(DIGIT_TOKEN.test(prevText) && normalized.tokens[cursor + 1])) {
            // Keep abbreviation-final period when acting as an inline label ("B.P. 130/90", "I.F.A. दे दी"),
            // but preserve trailing "." as sentence break when preceded by a numeric reading ("130/90 B.P. 7 mahine").
            trailingDotEnd = normalized.tokens[cursor]!.end;
            cursor += 1;
          } else {
            trailingDotEnd = partEnd;
          }
        }
      }
      if (matches) {
        const endOffset = trailingDotEnd >= 0 ? trailingDotEnd : normalized.tokens[cursor - 1]!.end;
        match = { text: abbreviation.text, start: normalized.tokens[index]!.start, end: endOffset };
        next = cursor;
        break;
      }
    }
    if (match) {
      tokens.push(match);
    } else {
      const current = normalized.tokens[index]!;
      const fused = FUSED_HUNDRED_PATTERN.exec(current.text);
      if (fused) {
        tokens.push(
          { text: fused[1]!, start: current.start, end: current.end },
          { text: 'सौ', start: current.start, end: current.end },
        );
      } else if (current.text === 'सो' && HINDI_MULTIPLIERS.has(tokens[tokens.length - 1]?.text ?? '')) {
        tokens.push({ text: 'सौ', start: current.start, end: current.end });
      } else {
        tokens.push(current);
      }
    }
    index = next;
  }
  return { original, text: tokens.map(({ text }) => text).join(' '), tokens };
}
