import type { ClinicalField, ParseContext } from '../engineContracts';
import { BP_ANCHORS, FOLLOW_UP_ANCHORS, MEDICINE_ALIASES, SYMPTOM_ALIASES } from '../language/aliases';
import { candidate, clauseBounds, evidenceSpan, indices, missing, phraseMatches, type ParsedField, type Token, type TokenMatch } from './common';

const negatives = new Set(['nahi', 'nahin', 'naheen', 'नहीं', 'नही', 'नहि', 'not', 'no', 'बिना']);
const uncertainty = new Set(['shayad', 'शायद', 'maybe', 'unclear', 'possibly', 'पता', 'संभव', 'ya', 'या', 'or']);
const copulas = new Set(['hai', 'hain', 'tha', 'thi', 'है', 'हैं', 'था', 'थी', 'is', 'was', 'present']);
const given = new Set(['diya', 'di', 'दिया', 'दी', 'दिए', 'दिये', 'given', 'administered', 'लगाया', 'लगाई', 'लगायी']);
const givingGlue = new Set(['de', 'दे', 'di', 'दी']);
const plans = new Set(['dena', 'deni', 'denge', 'देना', 'देनी', 'देंगे', 'planned', 'planning', 'plan']);
const discussions = new Set(['baat', 'बात', 'bare', 'बारे', 'discussed', 'discussion']);
const futurePassives = new Set(['jayega', 'jaayega', 'jaega', 'jayegi', 'jaayegi', 'jaegi', 'jayenge', 'jaayenge', 'जाएगा', 'जायेगा', 'जाएगी', 'जायेंगे', 'जाएंगे', 'will']);
const generalSymptomAbsence = ['no symptoms', 'koi lakshan nahi', 'कोई लक्षण नहीं'];
const generalMedicineAbsence = ['no medicines given', 'koi dawa nahi di', 'कोई दवा नहीं दी'];

type Mention = TokenMatch & { code: string };
type Report = Mention & { state: 'present' | 'absent' | 'ambiguous' | 'unknown'; range: TokenMatch; consumed: number[] };

function mentions(tokens: readonly Token[], aliases: Readonly<Record<string, readonly string[]>>): Mention[] {
  return Object.entries(aliases).flatMap(([code, phrases]) => phraseMatches(tokens, phrases).map((match) => ({ ...match, code })))
    .sort((a, b) => a.start - b.start || b.end - a.end);
}

function symptomMentions(tokens: readonly Token[]): Mention[] {
  return mentions(tokens, { ...SYMPTOM_ALIASES, all_symptoms_absent: generalSymptomAbsence });
}

function medicineMentions(tokens: readonly Token[]): Mention[] {
  return mentions(tokens, { ...MEDICINE_ALIASES, all_medicines_absent: generalMedicineAbsence });
}

function scopeFor(tokens: readonly Token[], mention: Mention, allMentions: readonly Mention[], otherAnchors: readonly TokenMatch[]): TokenMatch {
  const bounds = clauseBounds(tokens, mention.start);
  const next = [...allMentions, ...otherAnchors].filter((match) => match.start >= mention.end).sort((a, b) => a.start - b.start)[0];
  const prefixStart = (match: TokenMatch) => {
    const localBounds = clauseBounds(tokens, match.start);
    let start = match.start;
    while (start > localBounds.start && (negatives.has(tokens[start - 1]?.text ?? '') || uncertainty.has(tokens[start - 1]?.text ?? ''))) start -= 1;
    return start;
  };
  // A preposed qualifier for the next fact is excluded from this fact's suffix.
  // This keeps "bleeding hai no sir dard" from negating the reported bleeding.
  return { start: prefixStart(mention), end: Math.max(mention.end, Math.min(bounds.end, next ? prefixStart(next) : bounds.end)) };
}

function reportMention(tokens: readonly Token[], mention: Mention, allMentions: readonly Mention[], otherAnchors: readonly TokenMatch[], medicine: boolean): Report {
  const range = scopeFor(tokens, mention, allMentions, otherAnchors);
  const segment = tokens.slice(range.start, range.end);
  const negativeTokens = segment.filter(({ text }) => negatives.has(text));
  const uncertain = segment.some(({ text }) => uncertainty.has(text)) || tokens[range.end]?.text === '?' || tokens[range.start - 1]?.text === '?';
  const administered = segment.some(({ text }) => given.has(text));
  const planned = segment.some(({ text }) => plans.has(text) || discussions.has(text));
  const futurePassive = segment.some(({ text }) => futurePassives.has(text));
  let state: Report['state'];
  if (uncertain || negativeTokens.length > 1 || (medicine && administered && planned)) state = 'ambiguous';
  else if (medicine && futurePassive) state = 'unknown';
  else if (medicine && !administered) state = negativeTokens.length ? 'ambiguous' : 'unknown';
  else if (negativeTokens.length) state = 'absent';
  else state = 'present';

  // Unknown adjectives, dialect, numbers and dosage units are not consumed.
  const consumed = indices(mention.start, mention.end);
  if (state === 'present' || state === 'absent') {
    for (let index = range.start; index < range.end; index += 1) {
      const word = tokens[index]?.text ?? '';
      if (negatives.has(word) || copulas.has(word) || (medicine && (given.has(word) || givingGlue.has(word)))) consumed.push(index);
    }
  }
  return { ...mention, state, range, consumed };
}

function collect(field: ClinicalField, transcript: string, tokens: readonly Token[], context: ParseContext, reports: readonly Report[]): ParsedField<string[]> {
  if (!reports.length) return missing();
  const spans = reports.map(({ range }) => evidenceSpan(field, transcript, tokens, range)).filter((span) => span !== null);
  const present = reports.filter(({ state }) => state === 'present');
  const absent = reports.filter(({ state }) => state === 'absent');
  // A string[] cannot encode separate positive/negative facts safely. Keep all
  // original details and demand clarification rather than silently dropping one.
  if (reports.some(({ state }) => state === 'ambiguous') || (present.length > 0 && absent.length > 0)) {
    return candidate<string[]>(null, 'ambiguous', context.source, spans, [], 'OPTIONAL_FACTS_REQUIRE_CLARIFICATION');
  }
  if (!present.length && !absent.length) return candidate<string[]>(null, 'missing', context.source, spans);
  const value = [...new Set(present.map(({ code }) => code))];
  const consumed = reports.filter(({ state }) => state !== 'unknown').flatMap(({ consumed }) => consumed);
  return candidate(value, 'needs_confirmation', context.source, spans, consumed);
}

export function parseSymptoms(transcript: string, tokens: readonly Token[], context: ParseContext): ParsedField<string[]> {
  const symptoms = symptomMentions(tokens);
  const medicines = medicineMentions(tokens);
  const otherAnchors = [...medicines, ...phraseMatches(tokens, BP_ANCHORS), ...phraseMatches(tokens, FOLLOW_UP_ANCHORS)];
  return collect('symptoms', transcript, tokens, context,
    symptoms.map((mention) => reportMention(tokens, mention, symptoms, otherAnchors, false)));
}

export function parseMedicines(transcript: string, tokens: readonly Token[], context: ParseContext): ParsedField<string[]> {
  const medicines = medicineMentions(tokens);
  const symptoms = symptomMentions(tokens);
  const otherAnchors = [...symptoms, ...phraseMatches(tokens, BP_ANCHORS), ...phraseMatches(tokens, FOLLOW_UP_ANCHORS)];
  return collect('medicinesGiven', transcript, tokens, context,
    medicines.map((mention) => reportMention(tokens, mention, medicines, otherAnchors, true)));
}
