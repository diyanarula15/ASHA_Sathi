import type { ParseContext } from '../engineContracts';
import { BP_ANCHORS, MONTH_UNITS } from '../language/aliases';
import { parseBPNumber, parseNumber, parseOrdinal, type NumberParseResult } from '../language/numbers';
import { validateBP, validateMonths } from '../validation';
import { candidate, clauseBounds, evidenceSpan, indices, isNumberToken, missing, numberPrefix, numberSuffix, phraseMatches, sentenceBreaks, tokenText, type ParsedField, type Token, type TokenMatch } from './common';

type BP = { systolic: number; diastolic: number };
const separators = new Set([
  '/', 'by', 'upar', 'over', 'बाय', 'ऊपर', 'बटा', 'बटे',
  'बता', 'बात', 'बाई', 'बाये', 'बाए', 'बाएं', 'ओवर', 'स्लैश', 'slash', 'upon', '-',
]);
const bpGlue = new Set([':', '=', 'tha', 'hai', 'was', 'is', 'था', 'है']);
const bpFillers = new Set([
  'अभी', 'आज', 'abhi', 'aaj', 'लगभग', 'करीब', 'lagbhag', 'kareeb',
  'around', 'about', 'normal', 'high', 'low', 'आया', 'निकला', 'came', 'measured',
]);
const bpUncertainty = new Set(['शायद', 'shayad', 'maybe']);
const bpCopulas = new Set(['hai', 'tha', 'है', 'था', 'is', 'was']);
const bpJoiners = new Set(['aur', 'और', 'and', 'ya', 'या', 'or', ',', ';']);
const bpTrailingUnits = new Set([
  ...MONTH_UNITS, 'din', 'दिन', 'day', 'days',
  'hafte', 'hafta', 'हफ्ते', 'हफ़्ते', 'हफ्ता', 'हफ़्ता', 'saptah', 'saptaah', 'सप्ताह', 'week', 'weeks',
]);
const calendarMonthWords = new Set([
  'january', 'jan', 'जनवरी', 'february', 'feb', 'फरवरी',
  'march', 'mar', 'मार्च', 'april', 'apr', 'अप्रैल',
  'may', 'मई', 'june', 'jun', 'जून', 'july', 'jul', 'जुलाई',
  'august', 'aug', 'अगस्त', 'september', 'sep', 'sept', 'सितंबर', 'सितम्बर',
  'october', 'oct', 'अक्टूबर', 'november', 'nov', 'नवंबर', 'नवम्बर',
  'december', 'dec', 'दिसंबर', 'दिसम्बर',
]);
const bpUncertainSingleWords = new Set([
  'kya', 'क्या', '?', 'nahi', 'nahin', 'नहीं', 'नही', 'not', 'no',
  'shayad', 'शायद', 'maybe', 'pehle', 'पहले', 'pichhle', 'पिछले',
]);
const bpUncertainTwoWords: readonly (readonly [string, string])[] = [
  ['ya', 'nahi'], ['या', 'नहीं'], ['ho', 'sakta'], ['ho', 'sakti'], ['हो', 'सकता'], ['हो', 'सकती'],
  ['pata', 'nahi'], ['pata', 'nahin'], ['पता', 'नहीं'],
];

const pregnancyNonGestationAfter = new Set(['baad', 'बाद', 'later', 'pehle', 'पहले', 'ago']);
const pregnancyNonGestationBefore = new Set(['after', 'in', 'har', 'हर', 'every', 'agle', 'agale', 'अगले', 'next']);
const pregnancyUncertainWords = new Set([
  'nahi', 'nahin', 'नहीं', 'नही', 'not', 'no', 'shayad', 'शायद', 'maybe', 'kya', 'क्या', '?',
]);
const pregnancyUncertainTwoWords: readonly (readonly [string, string])[] = [
  ['ya', 'nahi'], ['या', 'नहीं'], ['ho', 'sakta'], ['ho', 'sakti'], ['हो', 'सकता'], ['हो', 'सकती'],
  ['pata', 'nahi'], ['pata', 'nahin'], ['पता', 'नहीं'],
];

function parseNumberOrOrdinal(input: string): NumberParseResult {
  const cardinal = parseNumber(input);
  return cardinal.status !== 'unrecognized' ? cardinal : parseOrdinal(input);
}

function hasUncertaintyInClause(tokens: readonly Token[], start: number, end: number, singleWords: ReadonlySet<string>, twoWords: readonly (readonly [string, string])[]): boolean {
  if (tokens[end]?.text === '?') return true;
  for (let index = start; index < end; index += 1) {
    const word = tokens[index]?.text ?? '';
    if (singleWords.has(word)) return true;
    const next = tokens[index + 1]?.text ?? '';
    if (index + 1 < end && twoWords.some(([first, second]) => first === word && second === next)) return true;
  }
  return false;
}

type Pair = { value: BP | null; range: TokenMatch; consumed: number[]; ambiguous: boolean };

/** A selected beneficiary does not make an explicitly attributed third-party value theirs. */
function thirdPartyAttribution(tokens: readonly Token[], index: number): boolean {
  const floor = clauseBounds(tokens, index).start;
  const words = tokens.slice(Math.max(floor, index - 6), index).map(({ text }) => text);
  const people = new Set(['पड़ोसन', 'पड़ोसी', 'padosan', 'padosi', 'neighbor', 'neighbour', 'पति', 'husband', 'माँ', 'मां', 'mother', 'बहन', 'sister']);
  return words.some((word) => people.has(word)) && words.some((word) => ['का', 'की', 'के', 'ka', 'ki', 'ke', "'", 's'].includes(word));
}

function readPair(tokens: readonly Token[], from: number, limit: number, evidenceStart: number): Pair {
  let start = from;
  let sawUncertainty = false;
  while (start < limit) {
    const word = tokens[start]?.text ?? '';
    if (bpUncertainty.has(word)) {
      sawUncertainty = true;
      start += 1;
    } else if (bpGlue.has(word) || bpFillers.has(word)) {
      start += 1;
    } else {
      break;
    }
  }
  let separator = start;
  while (separator < Math.min(limit, start + 9) && !separators.has(tokens[separator]?.text ?? '')) separator += 1;
  if (separator >= Math.min(limit, start + 9)) {
    return { value: null, range: { start: evidenceStart, end: Math.min(limit, Math.max(start + 1, Math.min(limit, start + 8))) }, consumed: [], ambiguous: false };
  }
  const left = parseBPNumber(tokenText(tokens, start, separator));
  const right = numberPrefix(tokens, separator + 1, limit, parseBPNumber);
  if (left.status !== 'parsed' || !right || right.value === null) {
    return { value: null, range: { start: evidenceStart, end: Math.min(limit, separator + 5) }, consumed: [], ambiguous: left.status === 'ambiguous' || !!right?.ambiguous };
  }
  // A three-component date/ratio must never be truncated into a BP pair.
  if (['/', '-'].includes(tokens[right.end]?.text ?? '') && isNumberToken(tokens[right.end + 1])) {
    return { value: null, range: { start: evidenceStart, end: right.end + 2 }, consumed: [], ambiguous: false };
  }
  const trailingWord = tokens[right.end + 1]?.text ?? '';
  const trailingNumberAmbiguous = isNumberToken(tokens[right.end])
    && !bpTrailingUnits.has(trailingWord)
    && !calendarMonthWords.has(trailingWord)
    && trailingWord !== '/'
    && trailingWord !== '-';
  return {
    value: { systolic: left.value, diastolic: right.value },
    range: { start: evidenceStart, end: right.end },
    consumed: indices(evidenceStart, right.end),
    ambiguous: sawUncertainty || trailingNumberAmbiguous,
  };
}

export function parseBP(transcript: string, tokens: readonly Token[], context: ParseContext, targeted = false): ParsedField<BP> {
  const anchors = phraseMatches(tokens, BP_ANCHORS);
  const starts = anchors.length ? anchors : targeted && tokens.length ? [{ start: 0, end: 0 }] : [];
  if (!starts.length) return missing();
  const pairs: Pair[] = [];
  for (const anchor of starts) {
    let limit = anchor.end;
    while (limit < tokens.length && !sentenceBreaks.has(tokens[limit]?.text ?? '')) limit += 1;
    const nextAnchor = anchors.find((next) => next.start > anchor.start);
    if (nextAnchor) limit = Math.min(limit, nextAnchor.start);
    const pair = readPair(tokens, anchor.end, limit, anchor.start);
    // A reading can immediately precede its label: "130/90 BP hai".
    let previousEnd = anchor.start;
    while (previousEnd > 0 && bpGlue.has(tokens[previousEnd - 1]?.text ?? '')) previousEnd -= 1;
    const floor = clauseBounds(tokens, anchor.start).start;
    let preceding: Pair | null = null;
    for (let from = Math.max(floor, previousEnd - 12); from < previousEnd; from += 1) {
      const found = readPair(tokens, from, previousEnd, from);
      if (found.value && found.range.end === previousEnd
        && !isNumberToken(tokens[from - 1]) && !['/', '-'].includes(tokens[from - 1]?.text ?? '')) {
        preceding = { ...found, range: { start: from, end: anchor.end }, consumed: indices(from, anchor.end) };
        break;
      }
    }
    if (pair.value || !preceding) pairs.push(pair);
    if (preceding) {
      pairs.push(preceding);
      // Check for competing readings preceding the anchor: "130/90 aur 150/100 BP hai".
      let prevStart = preceding.range.start;
      const prevAnchorEnd = anchors.filter((a) => a.end <= anchor.start).at(-1)?.end ?? 0;
      while (prevStart > prevAnchorEnd && bpJoiners.has(tokens[prevStart - 1]?.text ?? '')) {
        let prevEnd = prevStart - 1;
        while (prevEnd > prevAnchorEnd && bpCopulas.has(tokens[prevEnd - 1]?.text ?? '')) prevEnd -= 1;
        const prevFloor = Math.max(prevAnchorEnd, clauseBounds(tokens, Math.max(0, prevEnd - 1)).start);
        let earlier: Pair | null = null;
        for (let from = Math.max(prevFloor, prevEnd - 12); from < prevEnd; from += 1) {
          const found = readPair(tokens, from, prevEnd, from);
          if (found.value && found.range.end === prevEnd
            && !isNumberToken(tokens[from - 1]) && !['/', '-'].includes(tokens[from - 1]?.text ?? '')) {
            earlier = found;
            break;
          }
        }
        if (!earlier) break;
        pairs.push(earlier);
        prevStart = earlier.range.start;
      }
    }
    // One BP anchor can introduce competing pairs joined by aur/and (with optional copula).
    let cursor = pair.range.end;
    while (pair.value) {
      while (cursor < tokens.length && bpCopulas.has(tokens[cursor]?.text ?? '')) cursor += 1;
      if (!bpJoiners.has(tokens[cursor]?.text ?? '')) break;
      const continuedLimit = [',', ';'].includes(tokens[cursor]?.text ?? '') ? clauseBounds(tokens, cursor + 1, false).end : limit;
      const next = readPair(tokens, cursor + 1, continuedLimit, cursor + 1);
      if (!next.value) break;
      pairs.push(next);
      cursor = next.range.end;
    }
  }
  const spans = pairs.map(({ range }) => evidenceSpan('bp', transcript, tokens, range)).filter((span) => span !== null);
  const signatures = new Set(pairs.map(({ value }) => JSON.stringify(value)));
  if (signatures.size > 1 || pairs.some(({ ambiguous }) => ambiguous)) {
    return candidate<BP>(null, 'ambiguous', context.source, spans, [], 'COMPETING_BP_READINGS');
  }
  const value = pairs[0]?.value ?? null;
  if (pairs.some(({ range }) => thirdPartyAttribution(tokens, range.start))) {
    return candidate<BP>(null, 'ambiguous', context.source, spans, [], 'BP_PERSON_REQUIRES_CLARIFICATION');
  }
  const uncertain = pairs.some(({ range }) => {
    const bounds = clauseBounds(tokens, range.start);
    return hasUncertaintyInClause(tokens, bounds.start, bounds.end, bpUncertainSingleWords, bpUncertainTwoWords);
  });
  if (uncertain && value) return candidate<BP>(null, 'ambiguous', context.source, spans, [], 'BP_CONTEXT_REQUIRES_CLARIFICATION');
  const valid = validateBP(value).valid;
  return candidate(value, valid ? 'needs_confirmation' : 'invalid', context.source, spans,
    valid ? pairs.flatMap(({ consumed }) => consumed) : []);
}

export function parsePregnancy(transcript: string, tokens: readonly Token[], context: ParseContext, targeted = false): ParsedField<number> {
  const units = phraseMatches(tokens, MONTH_UNITS);
  const bpAnchors = units.length ? phraseMatches(tokens, BP_ANCHORS) : [];
  const readings: { value: number | null; range: TokenMatch; ambiguous: boolean }[] = [];
  for (const unit of units) {
    // Future/past/recurring intervals are not pregnancy duration.
    const afterWord = tokens[unit.end]?.text ?? '';
    if (pregnancyNonGestationAfter.has(afterWord)) continue;
    if ((afterWord === 'ke' || afterWord === 'के') && ['baad', 'बाद'].includes(tokens[unit.end + 1]?.text ?? '')) continue;
    const bounds = clauseBounds(tokens, unit.start);
    const before = numberSuffix(tokens, bounds.start, unit.start, parseNumberOrOrdinal);
    const preToken = tokens[(before?.start ?? unit.start) - 1]?.text ?? '';
    if (pregnancyNonGestationBefore.has(preToken)) continue;
    const after = before ? null : numberPrefix(tokens, unit.end, bounds.end);
    const found = before ?? after;
    const previousBP = bpAnchors.filter((anchor) => anchor.end <= (before?.start ?? bounds.start)).at(-1);
    const priorPair = previousBP && before ? readPair(tokens, previousBP.end, before.start, previousBP.start) : null;
    const clauseUncertain = hasUncertaintyInClause(tokens, bounds.start, bounds.end, pregnancyUncertainWords, pregnancyUncertainTwoWords);
    readings.push({
      value: thirdPartyAttribution(tokens, before?.start ?? unit.start) ? null : found?.value ?? null,
      range: { start: before?.start ?? unit.start, end: after?.end ?? unit.end },
      ambiguous: clauseUncertain
        || thirdPartyAttribution(tokens, before?.start ?? unit.start)
        || !!found?.ambiguous
        || (!!before && isNumberToken(tokens[before.start - 1]) && before.start > bounds.start && !priorPair?.value),
    });
  }
  if (!units.length && targeted && tokens.length) {
    const parsed = parseNumberOrOrdinal(tokenText(tokens, 0, tokens.length));
    const clauseUncertain = hasUncertaintyInClause(tokens, 0, tokens.length, pregnancyUncertainWords, pregnancyUncertainTwoWords);
    readings.push({
      value: parsed.status === 'parsed' ? parsed.value : null,
      range: { start: 0, end: tokens.length },
      ambiguous: clauseUncertain || parsed.status === 'ambiguous',
    });
  }
  if (!readings.length) return missing();
  const spans = readings.map(({ range }) => evidenceSpan('monthsPregnant', transcript, tokens, range)).filter((span) => span !== null);
  if (new Set(readings.map(({ value }) => value)).size > 1 || readings.some(({ ambiguous }) => ambiguous)) {
    return candidate<number>(null, 'ambiguous', context.source, spans, [], 'COMPETING_PREGNANCY_MONTHS');
  }
  const value = readings[0]?.value ?? null;
  const valid = validateMonths(value).valid;
  return candidate(value, valid ? 'needs_confirmation' : 'invalid', context.source, spans,
    valid ? readings.flatMap(({ range }) => indices(range.start, range.end)) : []);
}
