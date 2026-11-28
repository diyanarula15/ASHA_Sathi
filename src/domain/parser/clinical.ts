import type { ParseContext } from '../engineContracts';
import { BP_ANCHORS, MONTH_UNITS } from '../language/aliases';
import { parseBPNumber, parseNumber } from '../language/numbers';
import { validateBP, validateMonths } from '../validation';
import { candidate, clauseBounds, evidenceSpan, indices, isNumberToken, missing, numberPrefix, numberSuffix, phraseMatches, sentenceBreaks, tokenText, type ParsedField, type Token, type TokenMatch } from './common';

type BP = { systolic: number; diastolic: number };
const separators = new Set(['/', 'by', 'upar', 'over', 'बाय', 'ऊपर', 'बटा', 'बटे']);
const bpGlue = new Set([':', '=', 'tha', 'hai', 'was', 'is', 'था', 'है']);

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
  while (start < limit && bpGlue.has(tokens[start]?.text ?? '')) start += 1;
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
  return {
    value: { systolic: left.value, diastolic: right.value },
    range: { start: evidenceStart, end: right.end },
    consumed: indices(evidenceStart, right.end),
    ambiguous: isNumberToken(tokens[right.end]) && ![...MONTH_UNITS, 'din', 'दिन', 'day', 'days', 'hafte', 'हफ्ते', 'हफ़्ते', 'सप्ताह'].includes(tokens[right.end + 1]?.text ?? ''),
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
    if (preceding) pairs.push(preceding);
    // One BP anchor can introduce competing pairs joined by aur/and.
    let cursor = pair.range.end;
    while (pair.value && ['aur', 'और', 'and', 'ya', 'या', 'or', ',', ';'].includes(tokens[cursor]?.text ?? '')) {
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
    const words = tokens.slice(Math.max(bounds.start, range.start - 3), Math.min(bounds.end, range.end + 2)).map(({ text }) => text);
    return words.some((word) => ['nahi', 'nahin', 'नहीं', 'नही', 'not', 'no', 'shayad', 'शायद', 'maybe', 'pehle', 'पहले', 'pichhle', 'पिछले', '?'].includes(word));
  });
  if (uncertain && value) return candidate<BP>(null, 'ambiguous', context.source, spans, [], 'BP_CONTEXT_REQUIRES_CLARIFICATION');
  const valid = validateBP(value).valid;
  return candidate(value, valid ? 'needs_confirmation' : 'invalid', context.source, spans,
    valid ? pairs.flatMap(({ consumed }) => consumed) : []);
}

export function parsePregnancy(transcript: string, tokens: readonly Token[], context: ParseContext, targeted = false): ParsedField<number> {
  const units = phraseMatches(tokens, MONTH_UNITS);
  const readings: { value: number | null; range: TokenMatch; ambiguous: boolean }[] = [];
  for (const unit of units) {
    // A future interval is not pregnancy duration.
    if (['baad', 'बाद', 'later'].includes(tokens[unit.end]?.text ?? '')) continue;
    const bounds = clauseBounds(tokens, unit.start);
    const before = numberSuffix(tokens, bounds.start, unit.start);
    const after = before ? null : numberPrefix(tokens, unit.end, bounds.end);
    const found = before ?? after;
    const previousBP = phraseMatches(tokens, BP_ANCHORS).filter((anchor) => anchor.end <= (before?.start ?? bounds.start)).at(-1);
    const priorPair = previousBP && before ? readPair(tokens, previousBP.end, before.start, previousBP.start) : null;
    readings.push({
      value: thirdPartyAttribution(tokens, before?.start ?? unit.start) ? null : found?.value ?? null,
      range: { start: before?.start ?? unit.start, end: after?.end ?? unit.end },
      ambiguous: thirdPartyAttribution(tokens, before?.start ?? unit.start) || !!found?.ambiguous || (!!before && isNumberToken(tokens[before.start - 1]) && before.start > bounds.start && !priorPair?.value),
    });
  }
  if (!units.length && targeted && tokens.length) {
    const parsed = parseNumber(tokenText(tokens, 0, tokens.length));
    readings.push({ value: parsed.status === 'parsed' ? parsed.value : null,
      range: { start: 0, end: tokens.length }, ambiguous: parsed.status === 'ambiguous' });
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
