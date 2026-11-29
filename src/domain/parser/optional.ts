import type { EvidenceSpan, ParseContext } from '../engineContracts';
import { mergeFindings, summarizeFindings } from '../findings';
import { BP_ANCHORS, FOLLOW_UP_ANCHORS, MEDICINE_ALIASES, SYMPTOM_ALIASES } from '../language/aliases';
import { normalizeMedicalTranscript } from '../language/medical';
import { normalizeTranscript } from '../language/normalize';
import type { FindingContext, FindingStatus, ReportedFinding, VocabularySnapshot } from '../types';
import { compileClinicalAliases } from '../vocabulary';
import { candidate, clauseBounds, evidenceSpan, indices, missing, phraseMatches, sentenceBreaks, type ParsedField, type Token, type TokenMatch } from './common';

/*
 * Reusable cue sets. Every phrase is tokenized with the transcript normalizer, so Roman and
 * Devanagari spellings match the same way. No cue here is tied to a test sentence.
 */
const cues = (phrases: readonly string[]): readonly (readonly string[])[] =>
  phrases
    .map((phrase) => normalizeTranscript(phrase).tokens.map(({ text }) => text))
    .sort((a, b) => b.length - a.length);
const wordSet = (list: readonly string[]): ReadonlySet<string> =>
  new Set(list.map((word) => normalizeTranscript(word).text));

const NEGATIVE = wordSet([
  'nahi', 'nahin', 'naheen', 'na', 'नहीं', 'नही', 'नहि', 'न', 'ना', 'not', 'नॉट', 'no', 'बिना', 'without', 'denied', 'एब्सेंट', 'absent',
  'मना', 'mana', 'बंद', 'band', 'छोड़', 'chhod', 'रोक', 'rok', 'इनकार', 'inkar',
  'refused', 'refuse', 'stopped', 'stop', 'discontinued',
  'ठीक', 'thik', 'theek', 'उतर', 'utar', 'रुक', 'ruk', 'खत्म', 'khatm', 'khatam',
]);
const REFUSAL_OR_STOP = wordSet([
  'मना', 'mana', 'बंद', 'band', 'छोड़', 'chhod', 'रोक', 'rok', 'इनकार', 'inkar',
  'refused', 'refuse', 'stopped', 'stop', 'discontinued',
]);
const COPULA_PHRASES = ['hai', 'hain', 'है', 'हैं', 'is'];
const COPULA = wordSet(COPULA_PHRASES);
/** Administration verbs. One list feeds both the classifier cues and consumption. */
const ADMIN_PHRASES = [
  'diya', 'di', 'diye', 'दिया', 'दी', 'दिए', 'दिये', 'given', 'givan', 'गिवन', 'गिवेन', 'administered',
  'दिया गया', 'दी गई', 'दी गयी', 'दिए गए', 'diya gaya',
  'लगाया', 'लगाई', 'लगायी', 'लगा', 'लगी', 'लगे', 'lagaya', 'lagayi', 'lagai', 'laga', 'lagi', 'lage', 'lag gaya',
  'लगवाया', 'लगवाई', 'लगवायी', 'lagwaya', 'lagwayi',
  'ली', 'लिया', 'लिए', 'ले ली', 'ले लिया', 'li', 'liya', 'le li', 'le liya',
  'खा ली', 'खाया', 'खाई', 'kha li',
  'distributed', 'supplied', 'वितरित', 'received', 'mila', 'mili', 'मिला', 'मिली',
];
const ADMIN_CUES = cues(ADMIN_PHRASES);
const GIVING_GLUE = wordSet(['de', 'दे']);
/** Future auxiliaries of a passive ("... jayega", "... jana hai"); they follow a participle such as "lagaya"/"diya". */
const FUTURE_AUX_CUES = cues([
  'jayega', 'jaayega', 'jaega', 'jayegi', 'jaayegi', 'jaegi', 'jayenge', 'jaayenge',
  'जाएगा', 'जायेगा', 'जाएगी', 'जायेंगे', 'जाएंगे',
  'जाना है', 'जाना', 'जा सकता', 'जाना चाहिए', 'jana hai', 'jana',
]);
/** Infinitive or future plan verbs; "kal" alone is yesterday and never a plan. */
const PLAN_VERB_CUES = cues([
  'dena', 'deni', 'denge', 'देना', 'देनी', 'देंगे',
  'lagega', 'lagegi', 'lagenge', 'lagana', 'lagana hai', 'lagna hai',
  'लगेगा', 'लगेगी', 'लगेंगे', 'लगना', 'लगना है', 'लगाना', 'लगाना है', 'लगाएँगे', 'लगाएंगे',
  'planned', 'planning', 'plan', 'will', 'prescribed',
]);
const FUTURE_CUES = [...FUTURE_AUX_CUES, ...PLAN_VERB_CUES];
const PROGRESSIVE_CUES = cues(['raha hai', 'rahi hai', 'rahe hai', 'rahe hain', 'रहा है', 'रही है', 'रहे हैं']);
const COPULA_CUES = cues(COPULA_PHRASES);
/** Verb-like tokens that state a fact; the first one after a mention closes its own clause. */
const PREDICATE_CUES = [...COPULA_CUES, ...PROGRESSIVE_CUES, ...ADMIN_CUES, ...FUTURE_CUES].sort((a, b) => b.length - a.length);
const COORDINATORS = wordSet(['aur', 'और', 'and', 'एंड', 'एण्ड', 'tatha', 'तथा']);
const ALTERNATIVES = wordSet(['ya', 'या', 'or']);
const BHI = wordSet(['bhi', 'भी']);

const QUESTION = cues(['ya nahi', 'या नहीं', 'ki nahi', 'कि नहीं', 'की नहीं', 'kya', 'क्या']);
const UNCERTAIN = cues([
  'ho sakti', 'ho sakta', 'ho sakte', 'हो सकती', 'हो सकता', 'हो सकते',
  'shayad', 'शायद', 'maybe', 'possibly', 'sambhav', 'संभव', 'unclear',
  'pata nahi', 'pata nahin', 'पता',
]);
const HISTORY = cues(['pehle', 'पहले', 'pichhle', 'पिछले', 'pichhli', 'पिछली', 'last', 'previous']);
const PAST_COPULA = cues(['tha', 'thi', 'the', 'था', 'थी', 'थे', 'was', 'were', 'had']);
const CURRENT = cues(['ab bhi', 'abhi bhi', 'अब भी', 'अभी भी', 'still']);
const CONDITIONAL = cues([
  'agar', 'agr', 'अगर', 'yadi', 'यदि', 'if',
  'hone par', 'hone pe', 'होने पर', 'होने पे',
  'aane par', 'aane pe', 'आने पर', 'आने पे',
  'ho to', 'ho toh', 'हो तो', 'ho jaye to', 'jab', 'जब', 'when',
]);
const ALTERNATIVE_MULTI = cues(['दोनों में से एक', 'किसी एक', 'one of them', 'either one']);
const INSTRUCTION = cues(['batana', 'batayen', 'bataye', 'बताना', 'बताएं', 'बताएँ', 'dikhana', 'दिखाना', 'dhyan rakhna', 'सलाह', 'salah', 'advice', 'advised', 'recommended']);
const DISCUSSION = cues(['baat', 'बात', 'baare', 'bare', 'बारे', 'samjhaya', 'समझाया', 'jaankari', 'जानकारी', 'discussed', 'discuss', 'zikr', 'जिक्र', 'ज़िक्र']);
/** Clause-interrupting cues: a predicate before one of these closes the fact it states. */
const INTERRUPTING = [...CONDITIONAL, ...INSTRUCTION, ...DISCUSSION].sort((a, b) => b.length - a.length);

/** Words that may precede a mention inside the same clause and belong to its scope. */
const QUALIFIER = wordSet([
  'nahi', 'nahin', 'naheen', 'na', 'नहीं', 'नही', 'नहि', 'न', 'ना', 'not', 'नॉट', 'no', 'बिना', 'without', 'denied', 'एब्सेंट', 'absent',
  'shayad', 'शायद', 'maybe', 'possibly', 'sambhav', 'संभव', 'unclear',
  'kya', 'क्या', 'agar', 'agr', 'अगर', 'yadi', 'यदि', 'if', 'jab', 'जब', 'when',
  'pehle', 'पहले', 'pichhle', 'पिछले', 'pichhli', 'पिछली', 'last', 'previous',
  'was', 'were', 'had',
  'ab', 'abhi', 'bhi', 'अब', 'अभी', 'भी', 'still',
]);
const QUALIFIER_BRIDGES = wordSet([
  'तो', 'ही', 'भी', 'bhi', 'है', 'हैं', 'महीने', 'महीना', 'बार', 'मुलाकात', 'में', 'की', 'का', 'के', 'to', 'hi', 'in', 'visit',
  'हल्का', 'हल्की', 'हल्के', 'थोड़ा', 'थोड़ी', 'mild', 'slight', 'माइल्ड',
]);
const QUALIFIER_ANCHORS = wordSet([
  'nahi', 'nahin', 'naheen', 'na', 'नहीं', 'नही', 'नहि', 'न', 'ना', 'not', 'नॉट', 'no', 'बिना', 'without', 'denied', 'एब्सेंट', 'absent',
  'pehle', 'पहले', 'pichhle', 'पिछले', 'pichhli', 'पिछली', 'last', 'previous',
  'shayad', 'शायद', 'maybe', 'agar', 'अगर', 'yadi', 'यदि', 'if', 'ab', 'abhi', 'अब', 'अभी',
]);

const GENERAL_SYMPTOM_ABSENCE = [
  'no symptoms', 'no symptom', 'koi lakshan nahi', 'कोई लक्षण नहीं',
  'koi dikkat nahi', 'कोई दिक्कत नहीं',
  'नो सिम्पटम्स', 'नो सिंप्टम्स', 'नो सिम्टम्स', 'नो सिम्टन्स',
  'नॉ सिम्पटम्स', 'नॉ सिम्टम्स', 'नौ सिम्टम्स', 'नौ सिम्टन्स',
];
const GENERAL_MEDICINE_ABSENCE = [
  'no medicines given', 'no medicine given', 'no medicine',
  'नो मेडिसिन', 'नो मेडिसिन्स', 'नो मेडिसिन गिवन',
  'koi dawa nahi di', 'कोई दवा नहीं दी',
  'koi dawai nahi di', 'कोई दवाई नहीं दी', 'कोई दवा नहीं मिली',
];

type Mention = TokenMatch & { code: string; general: boolean };
type Group = { members: Mention[]; alternative: boolean; joiners: number[] };
type Unit = Group & { range: TokenMatch; prefixStart: number; general: boolean };
type Outcome = { status: FindingStatus; context: FindingContext };

function findMentions(tokens: readonly Token[], aliases: Readonly<Record<string, readonly string[]>>): Mention[] {
  const found = Object.entries(aliases).flatMap(([code, phrases]) =>
    phraseMatches(tokens, phrases).map((match) => ({ ...match, code, general: code.startsWith('all_') })));
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Mention[] = [];
  for (const mention of found) {
    const last = kept[kept.length - 1];
    if (!last || mention.start >= last.end) kept.push(mention);
  }
  return kept;
}

function mergeAliases<K extends string>(
  builtIn: Readonly<Record<K, readonly string[]>>,
  custom: Partial<Record<K, readonly string[]>>,
): Record<K, readonly string[]> {
  const merged = {} as Record<K, readonly string[]>;
  for (const code of Object.keys(builtIn) as K[]) {
    const extra = custom[code];
    if (!extra?.length) {
      merged[code] = builtIn[code];
      continue;
    }
    const combined = new Set<string>(builtIn[code]);
    for (const alias of extra) {
      combined.add(alias);
      const medicalNorm = normalizeMedicalTranscript(alias).text;
      if (medicalNorm) combined.add(medicalNorm);
    }
    merged[code] = [...combined];
  }
  return merged;
}

function symptomMentionsOf(tokens: readonly Token[], vocabulary?: VocabularySnapshot): Mention[] {
  const custom = compileClinicalAliases(vocabulary).symptoms;
  return findMentions(tokens, { ...mergeAliases(SYMPTOM_ALIASES, custom), all_symptoms_absent: GENERAL_SYMPTOM_ABSENCE });
}

function medicineMentionsOf(tokens: readonly Token[], vocabulary?: VocabularySnapshot): Mention[] {
  const custom = compileClinicalAliases(vocabulary).medicines;
  return findMentions(tokens, { ...mergeAliases(MEDICINE_ALIASES, custom), all_medicines_absent: GENERAL_MEDICINE_ABSENCE });
}

/** End index of a cue starting at `index`, or null when no cue starts there. */
function cueEndAt(words: readonly string[], index: number, list: readonly (readonly string[])[]): number | null {
  for (const cue of list) {
    if (cue.every((part, offset) => words[index + offset] === part)) return index + cue.length;
  }
  return null;
}

function containsCue(words: readonly string[], list: readonly (readonly string[])[]): boolean {
  return words.some((_, index) => cueEndAt(words, index, list) !== null);
}

/** Every token covered by an occurrence of any cue in the range. */
function coveredIndexes(words: readonly string[], from: number, to: number, list: readonly (readonly string[])[]): number[] {
  const covered: number[] = [];
  for (let index = from; index < to; index += 1) {
    const end = cueEndAt(words, index, list);
    if (end !== null) covered.push(...indices(index, Math.min(end, to)));
  }
  return covered;
}

/** Walks back over qualifiers (and short bridge tokens immediately preceding negation/history anchors). */
function walkBack(tokens: readonly Token[], index: number, floor: number, hasPreviousAnchor = false): number {
  let start = index;
  while (start > floor) {
    if (QUALIFIER.has(tokens[start - 1]!.text)) {
      start -= 1;
      continue;
    }
    // Step back over up to 2 bridge tokens ("तो", "ही", "है", "महीने", "बार") strictly when anchored by a qualifier leftwards.
    let probe = start - 1;
    let steps = 0;
    while (probe >= floor && steps < 3 && QUALIFIER_BRIDGES.has(tokens[probe]!.text)) {
      probe -= 1;
      steps += 1;
    }
    if (steps > 0 && probe >= floor && QUALIFIER_ANCHORS.has(tokens[probe]!.text)) {
      // In unpunctuated Hindi ("बुखार नहीं है आई एफ ए की गोली दे दी"), "<negative> <copula>"
      // closes the preceding clause and must not spill backward into the next clinical fact.
      const closesPriorClause = hasPreviousAnchor
        && NEGATIVE.has(tokens[probe]!.text)
        && COPULA.has(tokens[start - 1]!.text);
      if (closesPriorClause) break;
      start = probe;
      continue;
    }
    break;
  }
  return start;
}

/** A single coordinator or comma between two mentions joins them (no predicate between). */
function joinKind(word: string): 'alternative' | 'coordination' | null {
  if (ALTERNATIVES.has(word)) return 'alternative';
  if (COORDINATORS.has(word) || word === ',') return 'coordination';
  return null;
}

function groupMentions(tokens: readonly Token[], mentions: readonly Mention[], allowAdjacent = false): Group[] {
  const groups: Group[] = [];
  for (const mention of mentions) {
    const group = groups[groups.length - 1];
    const previous = group?.members[group.members.length - 1];
    const gap = group && previous && !previous.general && !mention.general ? mention.start - previous.end : -1;
    const kind = gap === 1
      ? joinKind(tokens[previous!.end]!.text)
      : allowAdjacent && gap === 0 && previous!.code !== mention.code
        ? 'coordination'
        : null;
    if (group && previous && kind) {
      group.members.push(mention);
      if (gap === 1) group.joiners.push(previous.end);
      group.alternative = group.alternative || kind === 'alternative';
    } else {
      groups.push({ members: [mention], alternative: false, joiners: [] });
    }
  }
  return groups;
}

function closingCueEndAt(words: readonly string[], index: number): number | null {
  const predicateEnd = cueEndAt(words, index, PREDICATE_CUES);
  if (predicateEnd !== null) return predicateEnd;
  return NEGATIVE.has(words[index] ?? '') ? index + 1 : null;
}

const TRAILING_FINITE_VERBS = wordSet([
  'है', 'हैं', 'था', 'थी', 'थे',
  'दिया', 'दी', 'दिए', 'दिये', 'देना', 'देनी',
  'लगा', 'लगी', 'लगे', 'लगाया', 'लगाई', 'लगायी',
  'मिला', 'मिली', 'करना', 'करनी', 'आना', 'मिलना',
  'hai', 'hain', 'tha', 'thi', 'the',
  'diya', 'di', 'diye', 'dena', 'deni', 'laga', 'lagi', 'lagaya', 'lagayi', 'lagai',
  'mila', 'mili', 'karna', 'karni', 'aana', 'milna',
]);
const NON_CONTENT_TAIL = new Set([
  ...sentenceBreaks, ':', '/', '-',
  ...COPULA, 'tha', 'thi', 'the', 'था', 'थी', 'थे', 'was', 'were', 'be', 'am', 'are', 'hoon', 'हूँ',
  ...QUALIFIER, ...COORDINATORS, ...ALTERNATIVES, ...BHI,
  'अभी', 'ही', 'तो', 'toh', 'tak', 'तक',
  'गया', 'गई', 'गए', 'हुआ', 'हुई', 'हुए', 'gaya', 'gayi', 'gai', 'gaye', 'hua', 'hui', 'hue',
]);

function hasTrailingFiniteClause(tailWords: readonly string[]): boolean {
  if (tailWords.length < 2) return false;
  const first = tailWords[0]!;
  if (COORDINATORS.has(first) || NEGATIVE.has(first) || BHI.has(first)) return false;
  if (
    containsCue(tailWords, CURRENT)
    || containsCue(tailWords, QUESTION)
    || containsCue(tailWords, UNCERTAIN)
    || containsCue(tailWords, HISTORY)
    || tailWords.some((word) => ALTERNATIVES.has(word))
  ) {
    return false;
  }
  let seenContent = false;
  for (const word of tailWords) {
    if (seenContent && TRAILING_FINITE_VERBS.has(word)) return true;
    if (!NON_CONTENT_TAIL.has(word)) seenContent = true;
  }
  return false;
}

const TRAILING_FOLLOWUP_UNITS = wordSet([
  'दिन', 'हफ्ते', 'हफ्ता', 'हफ़्ते', 'हफ़्ता', 'सप्ताह', 'महीने', 'महीना',
  'din', 'hafte', 'hafta', 'saptah', 'mahine', 'mahina',
  'day', 'days', 'week', 'weeks', 'month', 'months', 'डे', 'डेज', 'वीक', 'वीक्स',
]);
const TRAILING_FOLLOWUP_AFTER = wordSet(['बाद', 'baad', 'later']);
const TRAILING_FOLLOWUP_PREFIX = wordSet(['अगले', 'अगली', 'agle', 'agale', 'agali', 'next', 'after', 'आफ्टर']);

function hasTrailingFollowUpInterval(tailWords: readonly string[]): boolean {
  if (tailWords.length < 2) return false;
  if (TRAILING_FOLLOWUP_AFTER.has(tailWords[tailWords.length - 1]!)) return true;
  for (let i = 0; i < tailWords.length; i += 1) {
    if (!TRAILING_FOLLOWUP_UNITS.has(tailWords[i]!)) continue;
    const prev = tailWords[i - 1] ?? '';
    const prev2 = tailWords[i - 2] ?? '';
    const next1 = tailWords[i + 1] ?? '';
    const next2 = tailWords[i + 2] ?? '';
    if (TRAILING_FOLLOWUP_AFTER.has(next1) || (['के', 'ke'].includes(next1) && TRAILING_FOLLOWUP_AFTER.has(next2))) {
      return true;
    }
    if (TRAILING_FOLLOWUP_PREFIX.has(prev) || TRAILING_FOLLOWUP_PREFIX.has(prev2)) {
      return true;
    }
  }
  return false;
}

/**
 * Where a predicate (copula, progressive, administration, negative or plan verb) closes the fact it
 * states. When an interrupting cue (conditional, instruction, discussion), a trailing follow-up
 * interval, or a new unpunctuated finite clause follows that predicate, the predicate run ends the fact here.
 */
function predicateCut(tokens: readonly Token[], first: Mention, last: Mention, end: number): number | null {
  const words = tokens.map(({ text }) => text);
  for (let index = first.start; index < end; index += 1) {
    if (closingCueEndAt(words, index) === null) continue;
    let predicateEnd = index;
    let next = closingCueEndAt(words, predicateEnd);
    while (next !== null) {
      predicateEnd = next;
      next = closingCueEndAt(words, predicateEnd);
    }
    const cut = Math.min(end, Math.max(predicateEnd, last.end));
    for (let probe = cut; probe < end; probe += 1) {
      if (cueEndAt(words, probe, INTERRUPTING) !== null) return cut;
    }
    const tailWords = words.slice(cut, end);
    if (hasTrailingFiniteClause(tailWords) || hasTrailingFollowUpInterval(tailWords)) return cut;
    return null;
  }
  return null;
}

/**
 * Scope of one unit (a mention or a coordinated group): preposed qualifiers, the group's
 * shared predicate, bounded by the previous/next anchor, the clause end and any predicate cut.
 */
function unitScope(tokens: readonly Token[], members: readonly Mention[], anchors: readonly TokenMatch[]): { range: TokenMatch; prefixStart: number } {
  const first = members[0]!;
  const last = members[members.length - 1]!;
  const prev = anchors.filter((anchor) => anchor.end <= first.start).sort((a, b) => b.end - a.end)[0];
  const clauseStart = clauseBounds(tokens, first.start).start;
  const floor = Math.max(clauseStart, prev?.end ?? 0);
  const prefixStart = walkBack(tokens, first.start, floor, Boolean(prev && prev.end > clauseStart));
  let end = clauseBounds(tokens, last.start, members.length === 1).end;
  const next = anchors.filter((anchor) => anchor.start >= last.end).sort((a, b) => a.start - b.start)[0];
  if (next) {
    const nextClauseStart = clauseBounds(tokens, next.start).start;
    const nextFloor = Math.max(nextClauseStart, last.end);
    end = Math.min(end, walkBack(tokens, next.start, nextFloor, true));
  }
  end = Math.max(last.end, end);
  const cut = predicateCut(tokens, first, last, end);
  if (cut !== null) end = cut;
  return { range: { start: prefixStart, end }, prefixStart };
}

function classify(tokens: readonly Token[], unit: Unit, medicine: boolean): Outcome {
  const segment = tokens.slice(unit.range.start, unit.range.end).map(({ text }) => text);
  const has = (list: readonly (readonly string[])[]) => containsCue(segment, list);
  const attachedQuestion = tokens[unit.range.start - 1]?.text === '?' || tokens[unit.range.end]?.text === '?';
  const commaAfterWords = tokens[unit.range.end]?.text === ','
    ? tokens.slice(unit.range.end + 1, Math.min(tokens.length, unit.range.end + 5)).map(({ text }) => text)
    : [];
  const commaTagQuestion = commaAfterWords.length > 0 && cueEndAt(commaAfterWords, 0, QUESTION) !== null;
  if (attachedQuestion || commaTagQuestion || has(QUESTION)) return { status: 'ambiguous', context: 'question' };
  if (has(UNCERTAIN)) return { status: 'ambiguous', context: 'uncertain' };
  const whisperDidiAdmin = medicine && tokens[unit.members[unit.members.length - 1]!.end]?.text === 'दीदी';
  // A participle directly followed by a future auxiliary ("lagaya jayega", "diya jana hai") is a planned passive.
  const completedAdmin = segment.some((_, index) => {
    const end = cueEndAt(segment, index, ADMIN_CUES);
    const englishFuture = segment[index - 1] === 'will' || (segment[index - 1] === 'be' && segment[index - 2] === 'will');
    return end !== null && !englishFuture && cueEndAt(segment, end, FUTURE_AUX_CUES) === null;
  }) || whisperDidiAdmin;
  // Explicit refusal or stop ("मना कर दिया", "बंद कर दी") overrides administration verbs ("दिया"/"दी") cleanly.
  const explicitRefusalStop = segment.some((word) => REFUSAL_OR_STOP.has(word));
  // Explicit historical markers ("पिछले महीने", "पिछली बार", "पहले") always win; past copula alone yields on completed medicine admin.
  const historical = has(HISTORY) || (has(PAST_COPULA) && !(medicine && completedAdmin && !explicitRefusalStop));
  if (historical && !has(CURRENT)) return { status: 'ambiguous', context: 'historical' };
  if (unit.alternative || has(ALTERNATIVE_MULTI) || segment.some((word) => ALTERNATIVES.has(word)) || ALTERNATIVES.has(tokens[unit.range.start - 1]?.text ?? '')) {
    return { status: 'ambiguous', context: 'alternative' };
  }
  const PREFIX_CONDITIONAL = cues([
    'agar', 'agr', 'अगर', 'yadi', 'यदि', 'if', 'hone par', 'hone pe', 'होने पर', 'होने पे', 'aane par', 'aane pe', 'आने पर', 'आने पे', 'ho to', 'ho toh', 'हो तो',
  ]);
  const punctFloor = clauseBounds(tokens, unit.range.start, false).start;
  const prefixWindow = tokens.slice(Math.max(punctFloor, unit.prefixStart - 4), unit.prefixStart).map(({ text }) => text);
  const trailingPrefixConditional = containsCue(prefixWindow, PREFIX_CONDITIONAL)
    && !prefixWindow.some((word) => word === '.' || word === '।');
  if (has(CONDITIONAL) || trailingPrefixConditional) return { status: 'not_reported', context: 'conditional' };
  if (has(INSTRUCTION)) return { status: 'not_reported', context: 'instruction' };
  if (has(DISCUSSION)) return { status: 'not_reported', context: 'discussion' };
  if (medicine && completedAdmin && !explicitRefusalStop && has(FUTURE_CUES)) return { status: 'ambiguous', context: 'contradictory' };
  if (medicine && has(FUTURE_CUES) && !explicitRefusalStop) return { status: 'not_reported', context: 'planned' };
  if (medicine && !unit.general && !completedAdmin && !has(ADMIN_CUES) && !explicitRefusalStop) {
    // "IFA diya aur TT bhi": "also" after a coordinator cannot be attributed to a verb-less medicine.
    const afterCoordinator = COORDINATORS.has(tokens[unit.prefixStart - 1]?.text ?? '');
    if (afterCoordinator && segment.some((word) => BHI.has(word))) return { status: 'ambiguous', context: 'uncertain' };
    return { status: 'not_reported', context: 'unspecified' };
  }
  const negated = unit.general || explicitRefusalStop || segment.some((word) => NEGATIVE.has(word));
  return negated ? { status: 'absent', context: 'negated' } : { status: 'present', context: 'reported' };
}

/**
 * "Bleeding aur khoon nahi hai": a bare mention joined by a coordinator to a conjunct that
 * states a predicate or negation (without naming a known fact) cannot be settled.
 */
function bareBeforeCoordinatedPredicate(tokens: readonly Token[], unit: Unit, anchors: readonly TokenMatch[]): boolean {
  const words = tokens.map(({ text }) => text);
  const own = words.slice(unit.range.start, unit.range.end);
  if (containsCue(own, PREDICATE_CUES) || own.some((word) => NEGATIVE.has(word))) return false;
  if (!COORDINATORS.has(words[unit.range.end] ?? '')) return false;
  const conjunctStart = unit.range.end + 1;
  const nextAnchor = anchors.filter((anchor) => anchor.start >= conjunctStart).sort((a, b) => a.start - b.start)[0];
  const conjunctEnd = Math.min(clauseBounds(tokens, conjunctStart, false).end, nextAnchor?.start ?? Number.POSITIVE_INFINITY);
  const conjunct = words.slice(conjunctStart, conjunctEnd);
  return conjunct.some((word) => NEGATIVE.has(word)) || containsCue(conjunct, PREDICATE_CUES);
}

function consumedTokens(tokens: readonly Token[], unit: Unit, medicine: boolean): number[] {
  const words = tokens.map(({ text }) => text);
  const result = [...unit.members.flatMap((member) => indices(member.start, member.end)), ...unit.joiners];
  for (let index = unit.range.start; index < unit.range.end; index += 1) {
    const word = words[index]!;
    if (NEGATIVE.has(word) || COPULA.has(word) || (medicine && GIVING_GLUE.has(word))) result.push(index);
  }
  if (medicine) result.push(...coveredIndexes(words, unit.range.start, unit.range.end, ADMIN_CUES));
  return result;
}

const contradictory = (): Outcome => ({ status: 'ambiguous', context: 'contradictory' });

function parseOptional(field: 'symptoms' | 'medicinesGiven', transcript: string, tokens: readonly Token[], context: ParseContext): ParsedField<string[]> {
  const medicine = field === 'medicinesGiven';
  const own = medicine ? medicineMentionsOf(tokens, context.vocabulary) : symptomMentionsOf(tokens, context.vocabulary);
  if (!own.length) return missing();
  const other = medicine ? symptomMentionsOf(tokens, context.vocabulary) : medicineMentionsOf(tokens, context.vocabulary);
  const anchors: TokenMatch[] = [...own, ...other, ...phraseMatches(tokens, BP_ANCHORS), ...phraseMatches(tokens, FOLLOW_UP_ANCHORS)];

  const units: Unit[] = groupMentions(tokens, own, medicine).map((group) => ({
    ...group,
    ...unitScope(tokens, group.members, anchors),
    general: group.members[0]!.general,
  }));
  const outcomes: Outcome[] = units.map((unit) => classify(tokens, unit, medicine));
  // "bukhaar hua tha, ab bhi hai": comma-separated current continuation settles past-copula symptoms.
  if (!medicine) {
    units.forEach((unit, index) => {
      const outcome = outcomes[index]!;
      if (outcome.status !== 'ambiguous' || outcome.context !== 'historical') return;
      const segment = tokens.slice(unit.range.start, unit.range.end).map(({ text }) => text);
      if (containsCue(segment, HISTORY) || !containsCue(segment, PAST_COPULA)) return;
      if (tokens[unit.range.end]?.text !== ',') return;
      const nextStart = unit.range.end + 1;
      const nextClauseBounds = clauseBounds(tokens, nextStart, false);
      const nextAnchor = anchors.filter((anchor) => anchor.start >= nextStart).sort((a, b) => a.start - b.start)[0];
      if (nextAnchor && nextAnchor.start < nextClauseBounds.end
        && walkBack(tokens, nextAnchor.start, nextStart) <= nextStart) {
        return;
      }
      const nextEnd = Math.min(nextClauseBounds.end, nextAnchor?.start ?? Number.POSITIVE_INFINITY);
      const nextSegment = tokens.slice(nextStart, nextEnd).map(({ text }) => text);
      if (cueEndAt(nextSegment, 0, CURRENT) === null) return;
      if (nextSegment.some((word) => NEGATIVE.has(word))
        || containsCue(nextSegment, QUESTION)
        || containsCue(nextSegment, UNCERTAIN)
        || tokens[nextEnd]?.text === '?') {
        return;
      }
      outcomes[index] = { status: 'present', context: 'reported' };
      unit.range = { start: unit.range.start, end: nextEnd };
    });
  }
  // Repeated predicates do not turn an either/or into two established facts.
  for (let index = 1; index < units.length; index += 1) {
    const previous = units[index - 1]!;
    const current = units[index]!;
    const between = tokens.slice(previous.members.at(-1)!.end, current.members[0]!.start);
    if (between.some(({ text }) => ALTERNATIVES.has(text)) && !between.some(({ text }) => sentenceBreaks.has(text))) {
      outcomes[index - 1] = { status: 'ambiguous', context: 'alternative' };
      outcomes[index] = { status: 'ambiguous', context: 'alternative' };
    }
  }

  // "bleeding nahi hai aur sir dard bhi": bare coordinated symptom with "bhi" after an absent unit is ambiguous.
  if (!medicine) {
    for (let index = 1; index < units.length; index += 1) {
      if (outcomes[index - 1]?.status !== 'absent' || outcomes[index]?.status !== 'present') continue;
      const unit = units[index]!;
      const segment = tokens.slice(unit.range.start, unit.range.end).map(({ text }) => text);
      const afterCoordinator = COORDINATORS.has(tokens[unit.prefixStart - 1]?.text ?? '');
      if (afterCoordinator && !containsCue(segment, PREDICATE_CUES) && !segment.some((word) => NEGATIVE.has(word)) && segment.some((word) => BHI.has(word))) {
        outcomes[index] = { status: 'ambiguous', context: 'uncertain' };
      }
    }
  }

  units.forEach((unit, index) => {
    const outcome = outcomes[index]!;
    const settled = outcome.status === 'present' || (outcome.status === 'not_reported' && outcome.context === 'unspecified');
    if (!unit.general && unit.members.length === 1 && settled && bareBeforeCoordinatedPredicate(tokens, unit, anchors)) {
      outcomes[index] = { status: 'ambiguous', context: 'uncertain' };
    }
  });

  // "bleeding hai no sir dard": a preposed negative directly after a present predicate
  // cannot be attributed safely, so both facts need clarification.
  for (let index = 1; index < units.length; index += 1) {
    const previous = units[index - 1]!;
    const current = units[index]!;
    const prefix = tokens.slice(current.prefixStart, current.members[0]!.start).map(({ text }) => text);
    if (previous.range.end === current.prefixStart && prefix.some((word) => NEGATIVE.has(word))
      && outcomes[index - 1]!.status === 'present' && outcomes[index]!.status === 'absent') {
      outcomes[index - 1] = contradictory();
      outcomes[index] = contradictory();
    }
  }

  // "no symptoms, bleeding hai": a general absence contradicted by a present concept.
  const generalAbsent = units.some((unit, index) => unit.general && outcomes[index]!.status === 'absent');
  const conceptPresent = units.some((unit, index) => !unit.general && outcomes[index]!.status === 'present');
  if (generalAbsent && conceptPresent) {
    units.forEach((unit, index) => {
      if (unit.general || outcomes[index]!.status === 'present') outcomes[index] = contradictory();
    });
  }

  const spanOf = (unit: Unit): EvidenceSpan | null => evidenceSpan(field, transcript, tokens, unit.range);
  const mentionFindings: ReportedFinding[] = units.flatMap((unit, index) => {
    const span = spanOf(unit);
    const outcome = outcomes[index]!;
    return unit.members.map((member) => ({
      concept: member.code,
      status: outcome.status,
      context: outcome.context,
      evidence: span ? [span.text] : [],
    }));
  });
  const findings = mergeFindings(mentionFindings);
  const settledStatus = new Map(findings.map(({ concept, status }) => [concept, status]));
  const summary = summarizeFindings(findings);

  const established = (status: FindingStatus | undefined) => status === 'present' || status === 'absent';
  const consumed = units.flatMap((unit, index) => {
    if (!established(outcomes[index]!.status) || !unit.members.every((member) => established(settledStatus.get(member.code)))) return [];
    return consumedTokens(tokens, unit, medicine);
  });
  const spans = units.map(spanOf).filter((span): span is EvidenceSpan => span !== null);

  const result = candidate<string[]>(summary.value, summary.state, context.source, spans, consumed,
    summary.state === 'ambiguous' ? 'OPTIONAL_FACTS_REQUIRE_CLARIFICATION' : undefined);
  result.candidate.findings = findings;
  return result;
}

export function parseSymptoms(transcript: string, tokens: readonly Token[], context: ParseContext): ParsedField<string[]> {
  return parseOptional('symptoms', transcript, tokens, context);
}

export function parseMedicines(transcript: string, tokens: readonly Token[], context: ParseContext): ParsedField<string[]> {
  return parseOptional('medicinesGiven', transcript, tokens, context);
}
