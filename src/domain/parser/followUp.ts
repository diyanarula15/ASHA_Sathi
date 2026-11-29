import { addCalendarDays, addCalendarMonths, isISODate } from '../date';
import type { EvidenceSpan, ParseContext } from '../engineContracts';
import { FOLLOW_UP_ANCHORS, MEDICINE_ALIASES, MONTH_UNITS } from '../language/aliases';
import { normalizeText } from '../language/normalize';
import { parseNumber, parseOrdinal, type NumberParseResult } from '../language/numbers';
import { validateFollowUpDate } from '../validation';
import { candidate, clauseBounds, evidenceSpan, indices, missing, numberPrefix, numberSuffix, phraseMatches, type ParsedField, type Token, type TokenMatch } from './common';

const months: readonly (readonly string[])[] = [
  ['january', 'jan', 'जनवरी'], ['february', 'feb', 'फरवरी', 'फ़रवरी'],
  ['march', 'mar', 'मार्च'], ['april', 'apr', 'अप्रैल'], ['may', 'मई'],
  ['june', 'jun', 'जून'], ['july', 'jul', 'जुलाई'], ['august', 'aug', 'अगस्त'],
  ['september', 'sep', 'sept', 'सितंबर', 'सितम्बर'], ['october', 'oct', 'अक्टूबर'],
  ['november', 'nov', 'नवंबर', 'नवम्बर'], ['december', 'dec', 'दिसंबर', 'दिसम्बर'],
];
const dayUnits = new Set(['din', 'दिन', 'day', 'days']);
const weekUnits = new Set(['hafte', 'hafta', 'हफ्ते', 'हफ़्ते', 'हफ्ता', 'हफ़्ता', 'saptah', 'saptaah', 'सप्ताह', 'week', 'weeks']);
const monthUnits = new Set(MONTH_UNITS.map((unit) => normalizeText(unit)));
const afterWords = new Set(['baad', 'बाद', 'later']);
const nextMarkers = new Set(['agle', 'agale', 'अगले', 'next']);
const foreignDateMarkers = new Set(['dob', 'lmp', 'delivery', 'जन्म', 'डिलीवरी']);
const uncertaintyWords = new Set(['nahi', 'nahin', 'नहीं', 'नही', 'not', 'maybe', 'shayad', 'शायद', '?']);

type Reading = {
  value: string | null;
  state: 'needs_confirmation' | 'invalid' | 'ambiguous';
  span: EvidenceSpan;
  consumed: number[];
};

function integer(text: string): number | null {
  const parsed = parseNumber(text);
  return parsed.status === 'parsed' && Number.isInteger(parsed.value) ? parsed.value : null;
}

function parseNumberOrOrdinal(input: string): NumberParseResult {
  const cardinal = parseNumber(input);
  return cardinal.status !== 'unrecognized' ? cardinal : parseOrdinal(input);
}

function dateValue(year: number, month: number, day: number): string | null {
  if (year < 1000 || year > 9999) return null;
  const value = `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
  return isISODate(value) ? value : null;
}

export function parseFollowUp(transcript: string, tokens: readonly Token[], context: ParseContext, targeted = false): ParsedField<string> {
  const anchors = phraseMatches(tokens, FOLLOW_UP_ANCHORS);
  const medicines = phraseMatches(tokens, Object.values(MEDICINE_ALIASES).flat());
  const readings: Reading[] = [];
  const inRange = (match: TokenMatch, range: TokenMatch) => match.start >= range.start && match.start < range.end;
  const hasForeignBefore = (tokenIndex: number): boolean => {
    const bounds = clauseBounds(tokens, tokenIndex, false);
    let precedingForeign = -1;
    for (let index = bounds.start; index < tokenIndex; index += 1) {
      if (foreignDateMarkers.has(tokens[index]?.text ?? '')) precedingForeign = index;
    }
    const precedingFollowUp = anchors.filter((anchor) => inRange(anchor, bounds) && anchor.start <= tokenIndex).at(-1);
    return precedingForeign >= 0 && (!precedingFollowUp || precedingForeign > precedingFollowUp.start);
  };
  const hasForeignInClause = (bounds: TokenMatch): boolean =>
    tokens.slice(bounds.start, bounds.end).some(({ text }) => foreignDateMarkers.has(text));
  const contextual = (tokenIndex: number) => {
    if (hasForeignBefore(tokenIndex)) return false;
    const bounds = clauseBounds(tokens, tokenIndex, false);
    return targeted || anchors.some((anchor) => inRange(anchor, bounds));
  };
  const rangeFromOffsets = (start: number, end: number): TokenMatch => {
    const from = tokens.findIndex((token) => token.end > start);
    let to = from;
    while (to < tokens.length && (tokens[to]?.start ?? Infinity) < end) to += 1;
    return { start: Math.max(0, from), end: to };
  };

  const add = (value: string | null, range: TokenMatch, ambiguous = false, exactSpan?: EvidenceSpan) => {
    const span = exactSpan ?? evidenceSpan('followUpDate', transcript, tokens, range);
    if (!span) return;
    const valid = value !== null && validateFollowUpDate(value, context.draft.visitDate).valid;
    readings.push({ value, state: ambiguous ? 'ambiguous' : valid ? 'needs_confirmation' : 'invalid', span,
      consumed: valid && !ambiguous ? indices(range.start, range.end) : [] });
  };

  tokens.forEach((token, unitIndex) => {
    const isDay = dayUnits.has(token.text);
    const isWeek = weekUnits.has(token.text);
    const isMonth = monthUnits.has(token.text);
    if (!isDay && !isWeek && !isMonth) return;
    const bounds = clauseBounds(tokens, unitIndex);
    const hasMed = medicines.some((medicine) => inRange(medicine, bounds));
    const isNextPhrase = (isWeek || isMonth) && nextMarkers.has(tokens[unitIndex - 1]?.text ?? '');
    if (isNextPhrase) {
      const comeVerb = ['आना', 'aana'].includes(tokens[unitIndex + 1]?.text ?? '') ? 1 : 0;
      const phraseEnd = unitIndex + 1 + comeVerb;
      const wholeClause = unitIndex - 1 === bounds.start && phraseEnd === bounds.end && !hasMed && !hasForeignInClause(bounds);
      if (contextual(unitIndex) || wholeClause) {
        const words = tokens.slice(bounds.start, bounds.end).map(({ text }) => text);
        const uncertain = words.some((word) => uncertaintyWords.has(word)) || tokens[bounds.end]?.text === '?';
        const resolved = isMonth
          ? addCalendarMonths(context.draft.visitDate, 1)
          : addCalendarDays(context.draft.visitDate, 7);
        add(uncertain ? null : resolved, { start: unitIndex - 1, end: phraseEnd }, uncertain);
        return;
      }
    }
    const count = numberSuffix(tokens, bounds.start, unitIndex);
    const prevWord = tokens[(count?.start ?? unitIndex) - 1]?.text ?? '';
    const prefixWholeAfter = !!count && prevWord === 'after' && count.start - 1 === bounds.start && unitIndex + 1 === bounds.end && !hasMed && !hasForeignInClause(bounds);
    const prefixInterval = !!count && (['after', 'in'].includes(prevWord) && contextual(unitIndex) || prefixWholeAfter);
    const next1 = tokens[unitIndex + 1]?.text ?? '';
    const next2 = tokens[unitIndex + 2]?.text ?? '';
    const hasKeBaad = ['ke', 'के'].includes(next1) && afterWords.has(next2);
    const hasContextualMein = ['mein', 'me', 'में'].includes(next1) && contextual(unitIndex);
    const hasAfter = afterWords.has(next1) || hasKeBaad || hasContextualMein;
    if (!hasAfter && !prefixInterval) return;
    const suffixTokens = hasKeBaad ? 3 : 2;
    // A medicine schedule is not a follow-up appointment without an explicit anchor.
    if (!contextual(unitIndex) && hasMed) return;
    // Bare interval shorthand is accepted only as the whole clause. A future medicine,
    // symptom or unrelated activity is not an appointment without visit context.
    if (!contextual(unitIndex) && !prefixWholeAfter && !(count?.start === bounds.start && unitIndex + suffixTokens === bounds.end)) return;
    const words = tokens.slice(bounds.start, bounds.end).map(({ text }) => text);
    const uncertain = words.some((word) => uncertaintyWords.has(word)) || tokens[bounds.end]?.text === '?';
    let value: string | null = null;
    if (count?.value !== null && count?.value !== undefined && Number.isSafeInteger(count.value)) {
      value = isMonth
        ? addCalendarMonths(context.draft.visitDate, count.value)
        : addCalendarDays(context.draft.visitDate, count.value * (isWeek ? 7 : 1));
    }
    add(
      uncertain ? null : value,
      { start: (count?.start ?? unitIndex) - (prefixInterval ? 1 : 0), end: unitIndex + (prefixInterval ? 1 : suffixTokens) },
      !!count?.ambiguous || uncertain,
    );
  });

  // Direct offsets preserve original evidence even when digits are Devanagari.
  const digit = '[0-9०-९]';
  const isoPattern = new RegExp(`(?<!${digit})(${digit}{4})[-－](${digit}{1,2})[-－](${digit}{1,2})(?!${digit})`, 'gu');
  const numericPattern = new RegExp(`(?<!${digit})(${digit}{1,2})[/.\\-](${digit}{1,2})[/.\\-](${digit}{4})(?!${digit})`, 'gu');
  const explicitSpans: { start: number; end: number }[] = [];
  for (const match of transcript.matchAll(isoPattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const range = rangeFromOffsets(start, end);
    const clause = clauseBounds(tokens, range.start, true);
    const standaloneIsoClause = range.start === clause.start && range.end === clause.end && !hasForeignBefore(range.start);
    if (!contextual(range.start) && !standaloneIsoClause) continue;
    const year = integer(match[1] ?? ''); const month = integer(match[2] ?? ''); const day = integer(match[3] ?? '');
    add(year !== null && month !== null && day !== null ? dateValue(year, month, day) : null, range, false,
      { field: 'followUpDate', start, end, text: transcript.slice(start, end) });
    explicitSpans.push({ start, end });
  }
  for (const match of transcript.matchAll(numericPattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (explicitSpans.some((span) => start < span.end && end > span.start)) continue;
    const range = rangeFromOffsets(start, end);
    if (!contextual(range.start)) continue;
    const day = integer(match[1] ?? ''); const month = integer(match[2] ?? ''); const year = integer(match[3] ?? '');
    const ambiguous = day !== null && month !== null && day <= 12 && month <= 12 && day !== month;
    add(year !== null && month !== null && day !== null ? dateValue(year, month, day) : null, range, ambiguous,
      { field: 'followUpDate', start, end, text: transcript.slice(start, end) });
  }
  months.forEach((aliases, monthIndex) => {
    for (const month of phraseMatches(tokens, aliases)) {
      if (!contextual(month.start)) continue;
      const bounds = clauseBounds(tokens, month.start);
      const day = numberSuffix(tokens, bounds.start, month.start, parseNumberOrOrdinal);
      const year = numberPrefix(tokens, month.end, bounds.end);
      if (!day) {
        const dayAfter = numberPrefix(tokens, month.end, bounds.end, parseNumberOrOrdinal);
        let yearAfter = dayAfter ? numberPrefix(tokens, dayAfter.end, bounds.end) : null;
        if (!yearAfter && dayAfter && tokens[dayAfter.end]?.text === ',') {
          const afterComma = numberPrefix(tokens, dayAfter.end + 1, clauseBounds(tokens, dayAfter.end + 1).end);
          if (afterComma?.value !== null && afterComma?.value !== undefined && afterComma.value >= 1000 && afterComma.value <= 9999) {
            yearAfter = afterComma;
          }
        }
        add(dayAfter?.value !== null && dayAfter?.value !== undefined && yearAfter?.value !== null && yearAfter?.value !== undefined
          ? dateValue(yearAfter.value, monthIndex + 1, dayAfter.value) : null,
        { start: month.start, end: yearAfter?.end ?? dayAfter?.end ?? month.end }, !!dayAfter?.ambiguous || !!yearAfter?.ambiguous);
        continue;
      }
      add(day?.value !== null && day?.value !== undefined && year?.value !== null && year?.value !== undefined ? dateValue(year.value, monthIndex + 1, day.value) : null,
        { start: day?.start ?? month.start, end: year?.end ?? month.end }, !!day?.ambiguous || !!year?.ambiguous);
    }
  });

  tokens.forEach((token, index) => {
    if (token.text === 'tomorrow' && contextual(index)) {
      const bounds = clauseBounds(tokens, index);
      const words = tokens.slice(bounds.start, bounds.end).map(({ text }) => text);
      const uncertain = words.some((word) => uncertaintyWords.has(word)) || tokens[bounds.end]?.text === '?';
      add(uncertain ? null : addCalendarDays(context.draft.visitDate, 1), { start: index, end: index + 1 }, uncertain);
      return;
    }
    if (!['kal', 'कल', 'parson', 'परसों'].includes(token.text) || !contextual(index)) return;
    add(null, clauseBounds(tokens, index), true);
  });

  if (!readings.length) {
    if (!anchors.length && !targeted) return missing();
    if (!tokens.length) return missing();
    const ranges = anchors.length ? anchors.map((anchor) => clauseBounds(tokens, anchor.start)) : [{ start: 0, end: tokens.length }];
    const spans = ranges.map((range) => evidenceSpan('followUpDate', transcript, tokens, range)).filter((span) => span !== null);
    return candidate<string>(null, 'ambiguous', context.source, spans, [], 'FOLLOW_UP_REQUIRES_EXACT_DATE');
  }
  if (new Set(readings.map(({ value }) => value)).size > 1 || readings.some(({ state }) => state === 'ambiguous')) {
    return candidate<string>(null, 'ambiguous', context.source, readings.map(({ span }) => span), [], 'COMPETING_OR_UNCLEAR_FOLLOW_UP_DATE');
  }
  const first = readings[0];
  if (!first) return missing();
  const consumed = readings.flatMap(({ consumed }) => consumed);
  if (first.state === 'needs_confirmation') anchors.forEach(({ start, end }) => consumed.push(...indices(start, end)));
  return candidate(first.value, first.state, context.source, readings.map(({ span }) => span), consumed);
}
