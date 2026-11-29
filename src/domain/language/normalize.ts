export type NormalizedToken = {
  text: string;
  /** UTF-16 offsets in the original input, with an exclusive end. */
  start: number;
  end: number;
};

export type NormalizedText = {
  original: string;
  text: string;
  tokens: NormalizedToken[];
};

const graphemes = new Intl.Segmenter('hi', { granularity: 'grapheme' });

function canonicalize(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('hi-IN')
    .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[⁄∕／]/g, '/')
    .replace(/[‐‑‒–—−－]/g, '-')
    .replace(/[।॥]/g, '.')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/،/g, ',')
    .replace(/[\u200B\uFEFF]/g, ' ')
    .replace(/[\u200C\u200D]/g, '')
    // Normalize common Hindi nukta letters (preserving ड़/ढ़ used in 38, 48, 67, 68).
    .replace(/\u0958/g, 'क')
    .replace(/\u0959/g, 'ख')
    .replace(/\u095A/g, 'ग')
    .replace(/\u095B/g, 'ज')
    .replace(/\u095E/g, 'फ')
    .replace(/([कखगजफ])\u093C/g, '$1')
    .replace(/\u0901/g, '\u0902');
}

/**
 * Normalize for matching without substituting the original evidence.
 * Mapping each normalized grapheme back to its input span also handles NFKC
 * expansions (full-width characters, composed marks and compatibility digits).
 */
export function normalizeTranscript(original: string): NormalizedText {
  let canonical = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const segment of graphemes.segment(original)) {
    const value = canonicalize(segment.segment);
    canonical += value;
    for (let index = 0; index < value.length; index += 1) {
      starts.push(segment.index);
      ends.push(segment.index + segment.segment.length);
    }
  }

  const tokens: NormalizedToken[] = [];
  // Signs and fractions remain part of a numeric candidate for validation.
  // Every other non-whitespace symbol is retained, including unknown symbols.
  // A dash following a digit is punctuation (ISO dates/ranges), not a sign.
  const pattern = /(?<!\d)[+-]?(?:\d+(?:\.\d+)?|\.\d+)|[\p{L}\p{M}]+|[^\s]/gu;
  for (const match of canonical.matchAll(pattern)) {
    tokens.push({
      text: match[0],
      start: starts[match.index]!,
      end: ends[match.index + match[0].length - 1]!,
    });
  }
  return { original, text: tokens.map(({ text }) => text).join(' '), tokens };
}

export function normalizeText(value: string): string {
  return normalizeTranscript(value).text;
}
