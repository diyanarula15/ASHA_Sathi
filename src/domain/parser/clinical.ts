import type { ParseContext } from '../engineContracts';
import { BP_ANCHORS, FOLLOW_UP_ANCHORS, MEDICINE_ALIASES, MONTH_UNITS, SYMPTOM_ALIASES } from '../language/aliases';
import { parseBPNumber, parseNumber, parseOrdinal, type NumberParseResult } from '../language/numbers';
import { validateBP, validateMonths } from '../validation';
import { compileClinicalAliases } from '../vocabulary';
import { candidate, clauseBounds, evidenceSpan, indices, isNumberToken, missing, numberPrefix, numberSuffix, phraseMatches, sentenceBreaks, tokenText, type ParsedField, type Token, type TokenMatch } from './common';

type BP = { systolic: number; diastolic: number };
const separators = new Set([
  '/', 'by', 'upar', 'over', 'बाय', 'ऊपर', 'बटा', 'बटे', 'बट्टा',
  'बता', 'बात', 'बेटा', 'बाई', 'बाये', 'बाए', 'बाएं', 'बायें', 'बायीं', 'बायां', 'बायाँ',
  'भाई', 'ओवर', 'स्लैश', 'slash', 'upon', 'अपॉन', 'ऑन', '-',
]);
const numberFlankedSeparators = new Set(['बात', 'बेटा']);
const asrByNumberSlips = new Set(['बाईस', 'बाइस']);
const ENGLISH_ALPHA_WORD = /^[a-z]+$/;
const bpGlue = new Set([':', '=', 'tha', 'hai', 'was', 'is', 'था', 'है']);
const bpFillers = new Set([
  'अभी', 'आज', 'abhi', 'aaj', 'लगभग', 'करीब', 'lagbhag', 'kareeb',
  'around', 'about', 'normal', 'high', 'low', 'आया', 'निकला', 'came', 'measured',
]);
const bpUncertainty = new Set(['शायद', 'shayad', 'maybe']);
const bpCopulas = new Set(['hai', 'tha', 'है', 'था', 'is', 'was']);
const bpJoiners = new Set(['aur', 'और', 'and', 'ya', 'या', 'or', ',', ';']);
const bpContrastives = new Set(['lekin', 'लेकिन', 'par', 'पर', 'parantu', 'परंतु', 'magar', 'मगर', 'kintu', 'किंतु', 'but', 'however', 'now', 'ab', 'अब', 'abhi', 'अभी']);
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
  'shayad', 'शायद', 'maybe', 'pehle', 'पहले', 'pichhle', 'पिछले', 'pichhli', 'पिछली', 'last', 'previous',
  'galat', 'गलत', 'galti', 'गलती', 'wrong', 'agar', 'agr', 'अगर', 'yadi', 'यदि', 'if',
]);
const bpUncertainTwoWords: readonly (readonly [string, string])[] = [
  ['ya', 'nahi'], ['या', 'नहीं'], ['ho', 'sakta'], ['ho', 'sakti'], ['हो', 'सकता'], ['हो', 'सकती'],
  ['ho', 'to'], ['ho', 'toh'], ['हो', 'तो'], ['न', 'लिखें'], ['नहीं', 'लिखें'], ['na', 'likhen'],
  ['pata', 'nahi'], ['pata', 'nahin'], ['पता', 'नहीं'],
];

const pregnancyNonGestationAfter = new Set(['baad', 'बाद', 'later', 'pehle', 'पहले', 'ago', 'se', 'से', 'tak', 'तक', 'mein', 'me', 'में']);
const pregnancyNonGestationBefore = new Set([
  'after', 'आफ्टर', 'in', 'har', 'हर', 'every', 'एवरी',
  'agle', 'agale', 'अगले', 'next', 'नेक्स्ट',
  'pichhle', 'पिछले', 'pichhli', 'पिछली', 'last', 'लास्ट', 'previous', 'प्रीवियस', 'is', 'इस',
]);
const pregnancyFractionModifiers = new Set(['साढ़े', 'साढे', 'sadhe', 'सवा', 'sawa', 'पौने', 'paune', 'ढाई', 'अढ़ाई', 'dhai', 'डेढ़', 'dedh', 'आधा', 'half']);
const pregnancyUncertainWords = new Set([
  'nahi', 'nahin', 'नहीं', 'नही', 'not', 'no', 'shayad', 'शायद', 'maybe', 'kya', 'क्या', '?',
]);
const pregnancyUncertainTwoWords: readonly (readonly [string, string])[] = [
  ['ya', 'nahi'], ['या', 'नहीं'], ['ho', 'sakta'], ['ho', 'sakti'], ['हो', 'सकता'], ['हो', 'सकती'],
  ['pata', 'nahi'], ['pata', 'nahin'], ['पता', 'नहीं'],
];

const THIRD_PARTY_PEOPLE = new Set([
  'पड़ोसन', 'परोसन', 'पड़ोसी', 'परोसी', 'padosan', 'padosi', 'neighbor', 'neighbour',
  'पति', 'husband', 'माँ', 'मां', 'mother', 'बहन', 'sister',
  'सास', 'बेटी', 'बेटा', 'भाभी', 'चाची', 'मौसी', 'नानी', 'दादी',
]);
const THIRD_PARTY_LINKERS = new Set(['का', 'की', 'के', 'को', 'ने', 'ka', 'ki', 'ke', 'ko', 'ne', "'", 's']);
// Distinct downstream/upstream clinical clauses isolate unpunctuated Whisper negations like "कोई लक्षण नहीं".
const OPTIONAL_NEG_BOUNDARY_WORDS = [
  'लक्षण', 'दिक्कत', 'सूजन', 'बुखार', 'बुखोर', 'बुकहोर', 'सिरदर्द', 'खून', 'धुंधला',
  'सिम्पटम्स', 'सिंप्टम्स', 'सिम्टम्स', 'सिम्टन्स', 'स्वेलिंग', 'स्वैलिंग', 'फीवर', 'फिवर', 'हेडेक', 'इंजेक्शन',
  'दवा', 'दवाई', 'दवाइयां', 'दवाइयाँ', 'गोली', 'गोलियां', 'गोलियाँ', 'टैबलेट', 'टीका',
  'आईएफए', 'टीटी', 'आयरन', 'फोलिक', 'टिटनेस', 'तिटनेस', 'तितनेस',
  'symptoms', 'symptom', 'swelling', 'fever', 'headache', 'bleeding', 'medicine', 'medicines', 'ifa', 'tt',
  'lakshan', 'dikkat', 'soojan', 'sujan', 'bukhaar', 'bukhar', 'dawa', 'dawai', 'goli', 'teeka',
];
const BP_OTHER_ABSENCE_ANCHORS = [
  'कोई लक्षण', 'कोई दिक्कत', 'कोई दवा', 'कोई दवाई',
  'no symptoms', 'no symptom', 'no medicine', 'no medicines',
  'नो सिम्पटम्स', 'नो सिंप्टम्स', 'नो सिम्टम्स', 'नो सिम्टन्स',
  'नॉ सिम्पटम्स', 'नॉ सिम्टम्स', 'नौ सिम्टम्स', 'नौ सिम्टन्स',
  'नो मेडिसिन', 'नो मेडिसिन्स', 'बुखोर', 'बुकहोर',
];

function localFieldClause(tokens: readonly Token[], start: number, end: number): { start: number; end: number } {
  const bounds = clauseBounds(tokens, start);
  const optionalAnchors = phraseMatches(tokens, OPTIONAL_NEG_BOUNDARY_WORDS);
  const breakWords = new Set([...bpCopulas, ...bpJoiners, ...sentenceBreaks, 'है', 'हैं', 'था', 'थी', 'थे', 'दी', 'दिया', 'ली', 'मिली', 'लगा', 'लगी']);
  let localStart = bounds.start;
  for (let i = optionalAnchors.length - 1; i >= 0; i -= 1) {
    const anchor = optionalAnchors[i]!;
    if (anchor.end <= start && anchor.start >= bounds.start) {
      let clauseEnd = anchor.end;
      while (clauseEnd < start && clauseEnd < bounds.end && !breakWords.has(tokens[clauseEnd]?.text ?? '')) clauseEnd += 1;
      if (clauseEnd < start && breakWords.has(tokens[clauseEnd]?.text ?? '')) clauseEnd += 1;
      localStart = Math.max(localStart, clauseEnd);
      break;
    }
  }
  let localEnd = bounds.end;
  for (const anchor of optionalAnchors) {
    if (anchor.start >= end && anchor.start < bounds.end) {
      localEnd = Math.min(localEnd, anchor.start);
      break;
    }
  }
  // Ignore trailing "कोई <concept> नहीं" if directly adjacent before localEnd.
  return { start: localStart, end: localEnd };
}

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
  return words.some((word) => THIRD_PARTY_PEOPLE.has(word)) && words.some((word) => THIRD_PARTY_LINKERS.has(word));
}

function isValidBPSeparator(tokens: readonly Token[], index: number, start: number, limit: number): boolean {
  const word = tokens[index]?.text ?? '';
  if (!separators.has(word)) return false;
  if (numberFlankedSeparators.has(word)) {
    return index > start && index + 1 < limit && isNumberToken(tokens[index - 1]);
  }
  if (word === '-') {
    const prev = tokens[index - 1]?.text ?? '';
    const next = tokens[index + 1]?.text ?? '';
    if (ENGLISH_ALPHA_WORD.test(prev) && ENGLISH_ALPHA_WORD.test(next)) return false;
  }
  return true;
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
  const sepLimit = Math.min(limit, start + 9);
  while (separator < sepLimit && !isValidBPSeparator(tokens, separator, start, sepLimit)) separator += 1;
  if (separator >= sepLimit) {
    // Fallback 1: Whisper CPU int8 occasionally transcribes "बाय" ("by") as "बाईस" ("22") between two valid BP values.
    for (let slip = start + 1; slip < sepLimit - 1; slip += 1) {
      if (!asrByNumberSlips.has(tokens[slip]?.text ?? '')) continue;
      const leftSlip = parseBPNumber(tokenText(tokens, start, slip));
      const rightSlip = numberPrefix(tokens, slip + 1, limit, parseBPNumber);
      if (leftSlip.status === 'parsed' && rightSlip && rightSlip.value !== null
        && validateBP({ systolic: leftSlip.value, diastolic: rightSlip.value }).valid) {
        const trailingWord = tokens[rightSlip.end + 1]?.text ?? '';
        const trailingNumberAmbiguous = rightSlip.end < limit
          && isNumberToken(tokens[rightSlip.end])
          && !bpTrailingUnits.has(trailingWord)
          && !calendarMonthWords.has(trailingWord)
          && trailingWord !== '/'
          && trailingWord !== '-';
        return {
          value: { systolic: leftSlip.value, diastolic: rightSlip.value },
          range: { start: evidenceStart, end: rightSlip.end },
          consumed: indices(evidenceStart, rightSlip.end),
          ambiguous: sawUncertainty || trailingNumberAmbiguous,
        };
      }
    }
    // Fallback 2: Dropped separator directly after an explicit BP anchor or on the targeted BP screen
    // (e.g. "BP 120 80", "बीपी एक सौ बीस अस्सी"), accepted only when both numbers pass strict BP bounds.
    const firstNum = numberPrefix(tokens, start, limit, parseBPNumber);
    if (firstNum && firstNum.value !== null && !firstNum.ambiguous && firstNum.end < limit) {
      const afterFirst = tokens[firstNum.end]?.text ?? '';
      if (!bpTrailingUnits.has(afterFirst) && !calendarMonthWords.has(afterFirst)) {
        const secondNum = numberPrefix(tokens, firstNum.end, limit, parseBPNumber);
        const afterSecond = secondNum ? (tokens[secondNum.end]?.text ?? '') : '';
        if (secondNum && secondNum.value !== null && !secondNum.ambiguous
          && !bpTrailingUnits.has(afterSecond) && !calendarMonthWords.has(afterSecond)
          && !['/', '-'].includes(afterSecond)
          && validateBP({ systolic: firstNum.value, diastolic: secondNum.value }).valid) {
          const trailingWord = tokens[secondNum.end + 1]?.text ?? '';
          const trailingNumberAmbiguous = secondNum.end < limit
            && isNumberToken(tokens[secondNum.end])
            && !bpTrailingUnits.has(trailingWord)
            && !calendarMonthWords.has(trailingWord)
            && trailingWord !== '/'
            && trailingWord !== '-';
          return {
            value: { systolic: firstNum.value, diastolic: secondNum.value },
            range: { start: evidenceStart, end: secondNum.end },
            consumed: indices(evidenceStart, secondNum.end),
            ambiguous: sawUncertainty || trailingNumberAmbiguous,
          };
        }
      }
    }
    return { value: null, range: { start: evidenceStart, end: Math.min(limit, Math.max(start + 1, Math.min(limit, start + 8))) }, consumed: [], ambiguous: false };
  }
  let numStart = start;
  while (
    numStart < separator
    && !isNumberToken(tokens[numStart])
    && !/^[-+.]?[0-9०-९]/u.test(tokens[numStart]?.text ?? '')
    && parseBPNumber(tokenText(tokens, numStart, separator)).status !== 'parsed'
    && !bpUncertainSingleWords.has(tokens[numStart]?.text ?? '')
    && !bpJoiners.has(tokens[numStart]?.text ?? '')
  ) {
    numStart += 1;
  }
  const left = parseBPNumber(tokenText(tokens, numStart, separator));
  const right = numberPrefix(tokens, separator + 1, limit, parseBPNumber);
  if (left.status !== 'parsed' || !right || right.value === null) {
    return { value: null, range: { start: evidenceStart, end: Math.min(limit, separator + 5) }, consumed: [], ambiguous: left.status === 'ambiguous' || !!right?.ambiguous };
  }
  if (tokens[separator]?.text === '-' && Number.isInteger(left.value) && Number.isInteger(right.value) && left.value - right.value <= 20) {
    // Reject narrow dash ranges such as "140-130" while retaining clear BP values like "120-80".
    return { value: null, range: { start: evidenceStart, end: right.end }, consumed: [], ambiguous: true };
  }
  // A three-component date/ratio must never be truncated into a BP pair.
  if (['/', '-'].includes(tokens[right.end]?.text ?? '') && isNumberToken(tokens[right.end + 1])) {
    return { value: null, range: { start: evidenceStart, end: right.end + 2 }, consumed: [], ambiguous: false };
  }
  const trailingWord = tokens[right.end + 1]?.text ?? '';
  const trailingNumberAmbiguous = right.end < limit
    && isNumberToken(tokens[right.end])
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
  const customAliases = compileClinicalAliases(context.vocabulary);
  const otherAnchors = phraseMatches(tokens, [
    ...Object.values(MEDICINE_ALIASES).flat(),
    ...Object.values(SYMPTOM_ALIASES).flat(),
    ...Object.values(customAliases.medicines).flat(),
    ...Object.values(customAliases.symptoms).flat(),
    ...FOLLOW_UP_ANCHORS,
    ...BP_OTHER_ABSENCE_ANCHORS,
  ]);
  const pairs: Pair[] = [];
  for (let anchorIdx = 0; anchorIdx < starts.length; anchorIdx += 1) {
    const anchor = starts[anchorIdx]!;
    let limit = anchor.end;
    while (limit < tokens.length && !sentenceBreaks.has(tokens[limit]?.text ?? '')) limit += 1;
    const nextAnchor = anchors.length > 0 && anchorIdx + 1 < starts.length ? starts[anchorIdx + 1] : undefined;
    if (nextAnchor) limit = Math.min(limit, nextAnchor.start);
    const nextOther = otherAnchors.find((other) => other.start >= anchor.end);
    if (nextOther) limit = Math.min(limit, nextOther.start);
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
        preceding = {
          ...found,
          range: { start: from, end: pair.value ? previousEnd : anchor.end },
          consumed: indices(from, pair.value ? previousEnd : anchor.end),
        };
        break;
      }
    }
    if (pair.value || !preceding) pairs.push(pair);
    if (preceding) {
      pairs.push(preceding);
      // Check for competing readings preceding the anchor: "130/90 aur 150/100 BP hai".
      let prevStart = preceding.range.start;
      const prevAnchorEnd = anchorIdx > 0 ? starts[anchorIdx - 1]!.end : 0;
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
    // Check competing readings joined across copula/joiners OR contrastive transitions ("था, लेकिन अब 150/100" / "था। अभी 150/100").
    let cursor = pair.range.end;
    while (pair.value) {
      let scan = cursor;
      while (scan < tokens.length && (bpCopulas.has(tokens[scan]?.text ?? '') || tokens[scan]?.text === '.' || tokens[scan]?.text === ';')) {
        scan += 1;
      }
      const atJoiner = bpJoiners.has(tokens[scan]?.text ?? '') || bpContrastives.has(tokens[scan]?.text ?? '');
      const crossedBreak = scan > cursor;
      if (!atJoiner && !crossedBreak) break;
      while (scan < tokens.length && (bpJoiners.has(tokens[scan]?.text ?? '') || bpContrastives.has(tokens[scan]?.text ?? '') || bpCopulas.has(tokens[scan]?.text ?? ''))) {
        scan += 1;
      }
      const nextStop = Math.min(nextAnchor?.start ?? tokens.length, scan + 12);
      const next = readPair(tokens, scan, nextStop, scan);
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
    const local = localFieldClause(tokens, range.start, range.end);
    return hasUncertaintyInClause(tokens, local.start, local.end, bpUncertainSingleWords, bpUncertainTwoWords);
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
    // Future/past/recurring intervals and "1 महीने में" follow-ups are not pregnancy duration.
    const afterWord = tokens[unit.end]?.text ?? '';
    if (pregnancyNonGestationAfter.has(afterWord)) continue;
    if ((afterWord === 'ke' || afterWord === 'के') && ['baad', 'बाद'].includes(tokens[unit.end + 1]?.text ?? '')) continue;
    const bounds = clauseBounds(tokens, unit.start);
    const before = numberSuffix(tokens, bounds.start, unit.start, parseNumberOrOrdinal);
    const preToken = tokens[(before?.start ?? unit.start) - 1]?.text ?? '';
    if (pregnancyNonGestationBefore.has(preToken)) continue;
    const after = before ? null : numberPrefix(tokens, unit.end, bounds.end, parseNumberOrOrdinal);
    const found = before ?? after;
    const previousBP = bpAnchors.filter((anchor) => anchor.end <= (before?.start ?? bounds.start)).at(-1);
    const priorPair = previousBP && before && previousBP.end >= bounds.start
      ? readPair(tokens, previousBP.end, Math.min(bounds.end, before.end), previousBP.start)
      : null;
    if (priorPair?.range && priorPair.range.end > (before?.start ?? unit.start)) continue;
    const matchStart = before?.start ?? unit.start;
    const matchEnd = after?.end ?? unit.end;
    const local = localFieldClause(tokens, matchStart, matchEnd);
    const clauseUncertain = hasUncertaintyInClause(tokens, local.start, local.end, pregnancyUncertainWords, pregnancyUncertainTwoWords);
    const fractional = pregnancyFractionModifiers.has(preToken);
    readings.push({
      value: thirdPartyAttribution(tokens, matchStart) || fractional ? null : found?.value ?? null,
      range: { start: fractional ? matchStart - 1 : matchStart, end: matchEnd },
      ambiguous: clauseUncertain
        || thirdPartyAttribution(tokens, matchStart)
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
