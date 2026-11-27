import type { ParseContext } from '../engineContracts';
import { BP_ANCHORS, MONTH_UNITS } from '../language/aliases';
import { parseNumber } from '../language/numbers';
import { validateBP, validateMonths } from '../validation';
import { candidate, clauseBounds, evidenceSpan, indices, isNumberToken, missing, numberPrefix, numberSuffix, phraseMatches, sentenceBreaks, tokenText, type ParsedField, type Token, type TokenMatch } from './common';

type BP = { systolic: number; diastolic: number };
const separators = new Set(['/', 'by', 'upar', 'over', 'बाय', 'ऊपर']);
const bpGlue = new Set([':', '=', 'tha', 'hai', 'was', 'is', 'था', 'है']);

type Pair = { value: BP | null; range: TokenMatch; consumed: number[]; ambiguous: boolean };

function readPair(tokens: readonly Token[], from: number, limit: number, evidenceStart: number): Pair {
  let start = from;
  while (start < limit && bpGlue.has(tokens[start]?.text ?? '')) start += 1;
  let separator = start;
  while (separator < Math.min(limit, start + 9) && !separators.has(tokens[separator]?.text ?? '')) separator += 1;
  if (separator >= Math.min(limit, start + 9)) {
    return { value: null, range: { start: evidenceStart, end: Math.min(limit, Math.max(start + 1, Math.min(limit, start + 8))) }, consumed: [], ambiguous: false };
  }
  const left = parseNumber(tokenText(tokens, start, separator));
  const right = numberPrefix(tokens, separator + 1, limit);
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
    ambiguous: isNumberToken(tokens[right.end]),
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
    pairs.push(pair);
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
    readings.push({
      value: found?.value ?? null,
      range: { start: before?.start ?? unit.start, end: after?.end ?? unit.end },
      ambiguous: !!found?.ambiguous || (!!before && isNumberToken(tokens[before.start - 1]) && before.start > bounds.start),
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
