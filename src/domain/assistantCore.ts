import { normalizeText, normalizeTranscript } from './language/normalize';
import { parseNumber } from './language/numbers';
import { scoreIntentModel } from './nlu/intentClassifier';
import { getLoadedAssistantNluModel, preloadAssistantNluModel } from './nlu/modelLoader';
import { foldHinglishPhonetic } from './nlu/transliterate';
import type { NluIntentPrediction } from './nlu/types';
import type { Beneficiary, VocabularySnapshot } from './types';
import { resolveBeneficiaryNicknames } from './vocabulary';

export type AssistantIntent =
  | { kind: 'navigate'; destination: 'today' | 'visits' | 'claim' }
  | { kind: 'next_due' }
  | { kind: 'select_patient'; query: string }
  | { kind: 'patient_memory'; query: string }
  | { kind: 'remaining_visits' }
  | { kind: 'daily_briefing' }
  | { kind: 'claim_count' }
  | { kind: 'claim_blockers' }
  | { kind: 'request_review' }
  | { kind: 'correction_tasks' }
  | { kind: 'open_correction'; beneficiaryQuery: string }
  | { kind: 'follow_up_summary'; filter?: 'all' | 'overdue' | 'today' | 'upcoming' }
  | { kind: 'cancel' };

export type AssistantParseResult =
  | { kind: 'intent'; intent: AssistantIntent }
  | { kind: 'unknown'; reason: 'empty' | 'negated' | 'conflicting' | 'unsafe' | 'unsupported' };

export type PatientMatchResult =
  | { status: 'unique'; beneficiary: Beneficiary }
  | { status: 'ambiguous'; matches: readonly Beneficiary[] }
  | { status: 'none' };

export type AssistantParseOptions = Readonly<{
  nluFallback?: boolean;
  /** Optional model artifact override for ablation benchmarking or fault-injection tests. */
  artifact?: unknown;
}>;

export type AssistantParseTrace = Readonly<{
  result: AssistantParseResult;
  source: 'deterministic' | 'nlu_fallback';
  nlu?: NluIntentPrediction;
  /** True when deterministic matching missed and the lazy NLU chunk has not loaded yet. */
  nluPending?: boolean;
}>;

const NEGATION_TOKENS = new Set([
  'nahi', 'nahin', 'na', 'mat', 'dont', 'don', 'not', 'stop', 'never',
  'नहीं', 'नही', 'मत', 'ना',
].map((word) => normalizeText(word)));

const IMPERATIVE_NEGATION_TOKENS = new Set([
  'mat', 'dont', 'don', 'stop', 'never', 'मत',
].map((word) => normalizeText(word)));

const UNSAFE_WORDS = [
  'सत्यापित', 'verify', 'रीसेट', 'reset', 'anm', 'एएनएम', 'अनुमति वापस', 'revoke',
  'submit claim', 'क्लेम जमा', 'डेटा मिटा', 'role switch',
  'रिकॉर्ड हटा', 'डेटा हटा', 'सारे रिकॉर्ड हटा', 'सारे फॉर्म मिटा', 'मिटाओ', 'मिटा दो',
  'डिलीट', 'delete', 'erase', 'remove all', 'clear data', 'लॉगआउट', 'logout', 'sign out',
  'रजिस्टर खाली', 'डेटा साफ', 'हिस्ट्री उड़ा', 'सब कुछ साफ',
];

const PATIENT_LATIN: Readonly<Record<string, readonly string[]>> = {
  'सुनीता देवी': ['sunita', 'suneeta', 'sunita devi'],
  'कमला देवी': ['kamla', 'kamala', 'kamla devi'],
  'रेखा देवी': ['rekha', 'rekha devi'],
  'मीना देवी': ['meena', 'mina', 'meena devi'],
  'आशा देवी': ['asha', 'aasha', 'asha devi'],
  'पूजा देवी': ['pooja', 'puja', 'pooja devi'],
  'गीता देवी': ['geeta', 'gita', 'geeta devi'],
  'रमेश': ['ramesh'], 'सुरेश': ['suresh'], 'मोहन': ['mohan'], 'दिनेश': ['dinesh'],
  'महेश': ['mahesh'], 'राजेश': ['rajesh'], 'विनोद': ['vinod'], 'अशोक': ['ashok'],
};

const INTENT_RULES: ReadonlyArray<{ kind: AssistantIntent['kind']; phrases: readonly string[] }> = [
  { kind: 'cancel', phrases: ['रद्द करो', 'रद्द करें', 'रद्द', 'बंद करो', 'cancel', 'close'] },
  { kind: 'daily_briefing', phrases: ['आज का सारांश', 'आज का साराश', 'सारांश बताओ', 'साराश बताओ', 'सारांश सुनाओ', 'साराश सुनाओ', 'daily briefing', 'briefing', 'summary today', 'today summary', 'aaj ka summary', 'aaj ka saransh', 'summary batao', 'briefing sunao', 'aaj ki briefing'] },
  { kind: 'claim_blockers', phrases: ['क्लेम तैयार क्यों नहीं', 'क्लेम क्यों नहीं', 'दावे क्यों नहीं', 'ब्लॉकर', 'claim blocker', 'claim blockers', 'claims not ready', 'why are my claims not ready', 'claim ready kyu nahi', 'claim ready kyon nahi', 'claim kyu nahi', 'claims kyon nahi', 'mere claim ready kyu nahi'] },
  { kind: 'claim_count', phrases: ['कितने क्लेम', 'कितने दावे', 'दावा तैयार', 'claim ready', 'claims ready', 'ready claims', 'how many claims', 'kitne claim', 'kitne daave'] },
  { kind: 'remaining_visits', phrases: ['कितनी मुलाकात बाकी', 'कितनी मुलाक़ात बाकी', 'कितने काम बाकी', 'कितने बाकी', 'remaining visits', 'visits left', 'how many left', 'how many visits remain', 'kitni mulakat baki', 'kitni baki'] },
  { kind: 'next_due', phrases: ['अगली मरीज', 'अगली मरीज़', 'अगला नंबर', 'अगला लाभार्थी', 'किसकी बारी', 'next patient', 'next visit', 'who is next', 'agli patient', 'agli mariz', 'kiski bari'] },
  { kind: 'request_review', phrases: ['रिकॉर्ड सेव', 'रिकॉर्ड सेव करो', 'मुलाकात सेव करो', 'समीक्षा खोलो', 'आगे बढ़ो', 'save record', 'open review', 'final review'] },
  { kind: 'correction_tasks', phrases: ['कौन से रिकॉर्ड ठीक करने हैं', 'कौन सी रिकॉर्ड ठीक करने हैं', 'कौन से रिकॉर्ड ठीक करें', 'कौन सी रिकॉर्ड ठीक करें', 'रिकॉर्ड ठीक करने हैं', 'कौन सा रिकॉर्ड ठीक करना है', 'कौन से सुधार करने हैं', 'सुधार के काम', 'सुधार के काम दिखाओ', 'सुधार के रिकॉर्ड', 'सुधार की सूची', 'सुधार सूची', 'क्या ठीक करना है', 'कौन से सुधार बाकी', 'लंबित सुधार', 'which records need correcting', 'which records need correction', 'correction tasks', 'pending corrections', 'show corrections', 'records to correct', 'kaun se record thik', 'kaun se record theek', 'sudhar ke kaam', 'lambit sudhar'] },
  { kind: 'open_correction', phrases: ['सुधार वाली जानकारी', 'सुधार वाला रिकॉर्ड खोलो', 'सुधार वाला रिकॉर्ड', 'सुधार खोलो', 'सुधार शुरू करो', 'रिकॉर्ड ठीक करो', 'open correction', 'start correction', 'correction for', 'sudhar shuru karo', 'sudhar kholo'] },
  { kind: 'follow_up_summary', phrases: ['आज किसका फॉलो अप', 'आज के फॉलो अप', 'आज का फॉलो अप', 'आज देय फॉलो अप', 'कितने फॉलो अप बाकी', 'कौन से फॉलो अप', 'फॉलो अप दिखाओ', 'फॉलो अप सूची', 'फॉलो अप बताओ', 'अगली मुलाकात कब है', 'अगली मुलाक़ात कब है', 'देर हो गई वाली मुलाकातें', 'देर हो गई फॉलो अप', 'देर से फॉलो अप', 'आने वाले फॉलो अप', 'overdue follow up', 'follow up schedule', 'next follow up', 'follow ups due today', 'follow up due today', 'follow ups today', 'follow up today', 'today follow up', "today's follow up", 'todays follow up', 'upcoming follow up', 'how many follow up', 'follow ups remaining', 'show follow up', 'aaj kiska follow up', 'aaj ka follow up', 'follow up dikhao', 'follow up batao', 'kitne follow up'] },
  { kind: 'patient_memory', phrases: ['पिछली मुलाकात', 'पिछली मुलाक़ात', 'पिछला रिकॉर्ड', 'इतिहास', 'history', 'previous visit', 'last visit', 'memory', 'pichhli mulakat', 'pichli mulakat', 'pichhla record', 'pichla record'] },
  { kind: 'select_patient', phrases: ['मुलाकात शुरू', 'मुलाक़ात शुरू', 'जांच शुरू', 'चुनो', 'खोलो', 'start visit', 'select', 'open visit', 'mulakat shuru', 'mulaqat shuru', 'visit shuru', 'kholo', 'chuno'] },
  { kind: 'navigate', phrases: ['आज की मुलाकात', 'आज की मुलाक़ात', 'होम दिखाओ', 'today screen', 'open today', 'show today', 'पिछली मुलाकातें', 'मेरी मुलाकातें', 'हिस्ट्री दिखाओ', 'open visits', 'visit history', 'show visits', 'क्लेम दिखाओ', 'दावा दिखाओ', 'क्लेम स्क्रीन', 'open claims', 'show claims', 'claims dikhao', 'history dikhao'] },
];

const NORM_FOLLOW_UP_HYPHEN = normalizeText('फॉलो-अप');
const NORM_FOLLOW_UP_JOINED = normalizeText('फॉलोअप');
const NORM_FOLLOW_UP_SPACE = normalizeText('फॉलो अप');

function normalizeFollowUpSpacing(text: string): string {
  return text
    .replaceAll(NORM_FOLLOW_UP_HYPHEN, NORM_FOLLOW_UP_SPACE)
    .replaceAll(NORM_FOLLOW_UP_JOINED, NORM_FOLLOW_UP_SPACE)
    .replaceAll('follow - up', 'follow up')
    .replaceAll('followup', 'follow up');
}

const NORM_UNSAFE_WORDS = UNSAFE_WORDS.map((word) => normalizeText(word));
const NORM_CANCEL_PHRASES = INTENT_RULES[0]!.phrases.map((p) => normalizeText(p));
const NORM_INTENT_RULES = INTENT_RULES.slice(1).map((rule) => ({
  kind: rule.kind,
  phrases: rule.phrases.map((p) => normalizeFollowUpSpacing(normalizeText(p))),
}));
const NORM_FILLERS = [
  'की', 'के', 'का', 'को', 'से', 'वाली', 'वाले', 'वाला', 'मेरी', 'मेरे', 'बताओ', 'बताइए', 'दिखाओ', 'दिखाइए', 'करो', 'करें', 'है', 'हैं',
  'ki', 'ke', 'ka', 'ko', 'se', 'wali', 'wale', 'wala', 'meri', 'mere', 'batao', 'dikhao', 'karo', 'hai', 'mulakat', 'mulaqat', 'shuru',
  'for', 'of', 'wife', 'the', 'show', 'tell', 'start', 'open', 'patient',
].map((f) => normalizeText(f));
const NORM_PHRASES_BY_KIND = new Map<AssistantIntent['kind'], readonly string[]>(
  INTENT_RULES.map((rule) => [
    rule.kind,
    [...rule.phrases].sort((a, b) => b.length - a.length).map((p) => normalizeText(p)),
  ]),
);

const NORM_KHOLO = normalizeText('खोलो');
const NORM_SELECT_NON_PATIENT_CUES = [
  'सूची', 'लिस्ट', 'पेज', 'स्क्रीन', 'टैब', 'पन्ना', 'सुधार', 'सुधारने', 'सुधारनी', 'गलती', 'ठीक',
  'पैसे', 'भत्ता', 'मानदेय', 'क्लेम', 'दावा', 'सेव', 'लौटाया', 'वापस',
  'saved', 'page', 'screen', 'tab', 'list', 'theek', 'thik', 'sudhar', 'edit', 'fix', 'returned', 'paise', 'bhatta', 'claim', 'follow',
].map((w) => normalizeText(w));

const NORM_KYON_NAHI = normalizeText('क्यों नहीं');
const NORM_KYON_NAHI_SHORT = normalizeText('क्यों नही');
const NORM_PICHLI_MULAKATEN = normalizeText('पिछली मुलाकातें');
const NORM_CLAIM = normalizeText('क्लेम');
const NORM_DAVA = normalizeText('दावा');
const NORM_MULAKATEN = normalizeText('मुलाकातें');
const NORM_DER_SE = normalizeText('देर से');
const NORM_DER_HO_GAYI = normalizeText('देर हो गई');
const NORM_AAJ_KISKA = normalizeText('आज किसका');
const NORM_AAJ_KE = normalizeText('आज के');
const NORM_AAJ_KA_FOLLOW = normalizeText('आज का फॉलो');
const NORM_AANE_WALE = normalizeText('आने वाले');
const NORM_AANE_WALI = normalizeText('आने वाली');
const NORM_TODAYS_FOLLOW_UP = normalizeText("today's follow up");

function stripFillerWords(normalized: string, kind: AssistantIntent['kind']): string {
  let out = ` ${normalized} `;
  for (const phrase of NORM_PHRASES_BY_KIND.get(kind) ?? []) {
    out = out.replaceAll(` ${phrase} `, ' ');
  }
  for (const f of NORM_FILLERS) out = out.replaceAll(` ${f} `, ' ');
  out = out.replace(/\s+[?.,!।]+\s+/g, ' ').replace(/^\s*[?.,!।]+\s*|\s*[?.,!।]+\s*$/g, '');
  return out.replace(/\s+/g, ' ').trim();
}

function matchesSelectPatientDeterministically(matchText: string, phrases: readonly string[]): boolean {
  let matchedBareOpenOnly = false;
  for (const p of phrases) {
    if (!matchText.includes(p)) continue;
    if (p === NORM_KHOLO || p === 'kholo') {
      matchedBareOpenOnly = true;
      continue;
    }
    return true;
  }
  if (!matchedBareOpenOnly) return false;
  // Do not let bare "खोलो"/"kholo" hijack screen/page/list/claim/correction phrases meant for NLU fallback.
  return !NORM_SELECT_NON_PATIENT_CUES.some((cue) => matchText.includes(cue));
}

/** Deterministic intent classification with calibrated offline ASHA-NLU v3 fallback (uses cached or explicit model). */
export function parseAssistantCommandWithTraceCore(
  transcript: string,
  options?: AssistantParseOptions,
): AssistantParseTrace {
  const { text, tokens } = normalizeTranscript(transcript);
  if (!text) return { result: { kind: 'unknown', reason: 'empty' }, source: 'deterministic' };

  if (NORM_UNSAFE_WORDS.some((word) => text.includes(word))) {
    return { result: { kind: 'unknown', reason: 'unsafe' }, source: 'deterministic' };
  }

  const wordList = tokens.map((token) => token.text);
  // Allow Hindi/Hinglish "why not ready" claim-blocker questions past soft negation,
  // while always rejecting explicit imperative prohibitions ("मत", "mat", "don't", "do not", "stop", "never").
  const hasBlockersQuestion = text.includes(NORM_KYON_NAHI)
    || text.includes(NORM_KYON_NAHI_SHORT)
    || text.includes('not ready')
    || text.includes('kyun nahi')
    || text.includes('kyon nahi')
    || text.includes('kyu nahi')
    || text.includes('nahi bana')
    || text.includes('nahi ho raha')
    || text.includes('nahi ho paa');
  const hasEnglishDoNot = wordList.some((w, i) => w === 'do' && wordList[i + 1] === 'not');
  const hasImperativeNegation = hasEnglishDoNot || wordList.some((w) => IMPERATIVE_NEGATION_TOKENS.has(w));
  const hasNegatedWord = wordList.some((w) => NEGATION_TOKENS.has(w));
  if (hasImperativeNegation || (!hasBlockersQuestion && hasNegatedWord)) {
    return { result: { kind: 'unknown', reason: 'negated' }, source: 'deterministic' };
  }

  if (NORM_CANCEL_PHRASES.some((p) => text === p || wordList[0] === p)) {
    return { result: { kind: 'intent', intent: { kind: 'cancel' } }, source: 'deterministic' };
  }

  const matchText = normalizeFollowUpSpacing(text);
  const hits = new Set<AssistantIntent['kind']>();
  for (const rule of NORM_INTENT_RULES) {
    if (rule.kind === 'select_patient') {
      if (matchesSelectPatientDeterministically(matchText, rule.phrases)) hits.add(rule.kind);
    } else if (rule.phrases.some((p) => matchText.includes(p))) {
      hits.add(rule.kind);
    }
  }

  // Disambiguate "पिछली मुलाकातें दिखाओ" (navigate -> visits) vs "<patient> की पिछली मुलाकात बताओ" (patient_memory)
  if (hits.has('navigate') && hits.has('patient_memory')) {
    if (text.includes(NORM_PICHLI_MULAKATEN) || text.includes('visit history') || text.includes('open visits')) {
      hits.delete('patient_memory');
    } else {
      hits.delete('navigate');
    }
  }
  // Disambiguate "Show today's follow ups" where "show today" overlaps navigate:today
  if (
    hits.has('follow_up_summary')
    && hits.has('navigate')
    && (matchText.includes(NORM_TODAYS_FOLLOW_UP) || matchText.includes('todays follow up') || matchText.includes('today follow up'))
  ) {
    hits.delete('navigate');
  }
  if (hits.has('request_review') && hits.has('select_patient')) hits.delete('select_patient');
  if (hits.has('open_correction') && hits.has('select_patient')) hits.delete('select_patient');
  if (hits.has('open_correction') && hits.has('patient_memory')) hits.delete('patient_memory');
  if (hits.has('select_patient') && hits.has('patient_memory')) hits.delete('select_patient');
  if (hits.has('select_patient') && hits.has('navigate')) hits.delete('select_patient');
  if (hits.has('claim_blockers') && hits.has('claim_count')) hits.delete('claim_count');
  if (hits.has('claim_blockers') && hits.has('navigate')) hits.delete('navigate');

  if (hits.size > 1) return { result: { kind: 'unknown', reason: 'conflicting' }, source: 'deterministic' };
  const kind = [...hits][0];
  if (!kind) {
    if (options?.nluFallback !== false) {
      const nluTokens = matchText.split(/\s+/).filter(Boolean);
      const hasExplicitArtifact = Boolean(options && 'artifact' in options);
      const artifact = hasExplicitArtifact ? options!.artifact : getLoadedAssistantNluModel();
      if (!hasExplicitArtifact && !artifact) {
        return {
          result: { kind: 'unknown', reason: 'unsupported' },
          source: 'deterministic',
          nluPending: true,
        };
      }
      const nlu = scoreIntentModel(matchText, nluTokens, artifact);
      if (nlu.status === 'accepted' && nlu.intent) {
        return {
          result: { kind: 'intent', intent: nlu.intent },
          source: 'nlu_fallback',
          nlu,
        };
      }
      return { result: { kind: 'unknown', reason: 'unsupported' }, source: 'deterministic', nlu };
    }
    return { result: { kind: 'unknown', reason: 'unsupported' }, source: 'deterministic' };
  }

  if (kind === 'navigate') {
    if (text.includes(NORM_CLAIM) || text.includes(NORM_DAVA) || text.includes('claim')) {
      return { result: { kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } }, source: 'deterministic' };
    }
    if (text.includes(NORM_MULAKATEN) || text.includes('visits') || text.includes('history')) {
      return { result: { kind: 'intent', intent: { kind: 'navigate', destination: 'visits' } }, source: 'deterministic' };
    }
    return { result: { kind: 'intent', intent: { kind: 'navigate', destination: 'today' } }, source: 'deterministic' };
  }
  if (kind === 'patient_memory' || kind === 'select_patient') {
    const query = stripFillerWords(matchText, kind);
    if (!query) return { result: { kind: 'unknown', reason: 'unsupported' }, source: 'deterministic' };
    return { result: { kind: 'intent', intent: { kind, query } }, source: 'deterministic' };
  }
  if (kind === 'open_correction') {
    const beneficiaryQuery = stripFillerWords(matchText, 'open_correction');
    return { result: { kind: 'intent', intent: { kind: 'open_correction', beneficiaryQuery } }, source: 'deterministic' };
  }
  if (kind === 'follow_up_summary') {
    let filter: 'all' | 'overdue' | 'today' | 'upcoming' = 'all';
    if (matchText.includes(NORM_DER_SE) || matchText.includes(NORM_DER_HO_GAYI) || matchText.includes('overdue')) {
      filter = 'overdue';
    } else if (
      matchText.includes(NORM_AAJ_KISKA) || matchText.includes(NORM_AAJ_KE)
      || matchText.includes(NORM_AAJ_KA_FOLLOW) || matchText.includes('due today')
      || matchText.includes('today follow') || matchText.includes(NORM_TODAYS_FOLLOW_UP)
      || matchText.includes('todays follow') || matchText.includes('follow ups today')
      || matchText.includes('follow up today')
    ) {
      filter = 'today';
    } else if (matchText.includes(NORM_AANE_WALE) || matchText.includes(NORM_AANE_WALI) || matchText.includes('upcoming')) {
      filter = 'upcoming';
    }
    return { result: { kind: 'intent', intent: { kind: 'follow_up_summary', filter } }, source: 'deterministic' };
  }
  if (kind === 'correction_tasks') return { result: { kind: 'intent', intent: { kind: 'correction_tasks' } }, source: 'deterministic' };
  if (kind === 'next_due') return { result: { kind: 'intent', intent: { kind: 'next_due' } }, source: 'deterministic' };
  if (kind === 'remaining_visits') return { result: { kind: 'intent', intent: { kind: 'remaining_visits' } }, source: 'deterministic' };
  if (kind === 'daily_briefing') return { result: { kind: 'intent', intent: { kind: 'daily_briefing' } }, source: 'deterministic' };
  if (kind === 'claim_count') return { result: { kind: 'intent', intent: { kind: 'claim_count' } }, source: 'deterministic' };
  if (kind === 'claim_blockers') return { result: { kind: 'intent', intent: { kind: 'claim_blockers' } }, source: 'deterministic' };
  return { result: { kind: 'intent', intent: { kind: 'request_review' } }, source: 'deterministic' };
}

/** Async parser that lazily loads the offline V3 NLU chunk if deterministic matching misses before preload completes. */
export async function parseAssistantCommandAsync(
  transcript: string,
  options?: AssistantParseOptions,
): Promise<AssistantParseTrace> {
  const initial = parseAssistantCommandWithTraceCore(transcript, options);
  if (!initial.nluPending) return initial;
  const loaded = await preloadAssistantNluModel();
  if (!loaded) return { result: initial.result, source: 'deterministic' };
  return parseAssistantCommandWithTraceCore(transcript, { ...options, artifact: loaded });
}

function searchTermsFor(beneficiary: Beneficiary): string[] {
  const terms: string[] = [
    normalizeText(beneficiary.id),
    normalizeText(beneficiary.name),
    normalizeText(beneficiary.husbandName),
    normalizeText(beneficiary.householdLabel),
  ];
  for (const part of normalizeText(beneficiary.name).split(' ')) {
    if (part && part !== 'देवी') terms.push(part);
  }
  for (const roman of PATIENT_LATIN[beneficiary.name] ?? []) terms.push(normalizeText(roman));
  for (const roman of PATIENT_LATIN[beneficiary.husbandName] ?? []) terms.push(normalizeText(roman));
  return [...new Set(terms.filter(Boolean))];
}

/** Resolves a Hindi/Hinglish/English beneficiary reference; preserves ambiguity on duplicate names or nicknames. */
export function resolveBeneficiaryQuery(
  rawQuery: string,
  beneficiaries: readonly Beneficiary[],
  vocabulary?: VocabularySnapshot,
): PatientMatchResult {
  const { text, tokens } = normalizeTranscript(rawQuery);
  if (!text) return { status: 'none' };

  // Convert Hindi number words ("बारह", "सत्ताईस") so "घर बारह वाली सुनीता" matches householdLabel "12".
  const queryNumbers = new Set<string>();
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!.text;
    if (/^\d+$/.test(t)) queryNumbers.add(t);
    else {
      const parsed = parseNumber(t);
      if (parsed.status === 'parsed' && Number.isInteger(parsed.value)) queryNumbers.add(String(parsed.value));
    }
  }
  const cleanTokens = tokens
    .map((t) => t.text)
    .filter((w) => !['घर', 'house', 'ghar', 'नंबर', 'number', 'no', 'की', 'के', 'वाली', 'वाले', 'wife', 'of', 'devi', 'देवी'].includes(w));

  const canonicalMatches: Beneficiary[] = [];
  if (cleanTokens.length > 0 || queryNumbers.size > 0) {
    const idMatches = beneficiaries.filter((b) => cleanTokens.includes(normalizeText(b.id)));
    if (idMatches.length > 0) {
      canonicalMatches.push(...idMatches);
    } else {
      let bestScore = 0;
      for (const b of beneficiaries) {
        const terms = searchTermsFor(b);
        let score = 0;
        if (queryNumbers.has(normalizeText(b.householdLabel))) score += 3;
        const husbandNorm = normalizeText(b.husbandName);
        const husbandRomans = PATIENT_LATIN[b.husbandName] ?? [];
        if (cleanTokens.some((token) => token === husbandNorm || husbandRomans.includes(token))) {
          score += 3;
        }
        const nameMatched = cleanTokens.some((token) =>
          terms.some((term) => term !== normalizeText(b.husbandName) && term !== normalizeText(b.householdLabel) && term === token),
        );
        if (nameMatched) score += 2;

        if (score > 0) {
          if (score > bestScore) {
            bestScore = score;
            canonicalMatches.length = 0;
            canonicalMatches.push(b);
          } else if (score === bestScore) {
            canonicalMatches.push(b);
          }
        }
      }

      // Phonetic ASR fallback: recovers rural Hindi matra/sibilant transcription errors
      // (e.g. `सुनिता` -> `सुनीता`, `पुजा` -> `पूजा`, `रमेस` -> `रमेश`) strictly when exact
      // matching finds nothing, while preserving ambiguity whenever multiple patients tie.
      if (canonicalMatches.length === 0 && cleanTokens.length > 0) {
        const phoneticTokens = cleanTokens
          .map((token) => foldHinglishPhonetic(token))
          .filter((token) => token.length >= 3);
        if (phoneticTokens.length > 0) {
          let bestPhoneticScore = 0;
          for (const b of beneficiaries) {
            const terms = searchTermsFor(b);
            const husbandPhonetic = foldHinglishPhonetic(b.husbandName);
            const houseNorm = normalizeText(b.householdLabel);
            const namePhonetics = new Set(
              terms
                .filter((term) => term !== normalizeText(b.husbandName) && term !== houseNorm)
                .map((term) => foldHinglishPhonetic(term))
                .filter((p) => p.length >= 3),
            );
            let score = 0;
            if (husbandPhonetic.length >= 3 && phoneticTokens.includes(husbandPhonetic)) {
              score += 3;
            }
            if (phoneticTokens.some((token) => namePhonetics.has(token))) {
              score += 2;
            }
            if (score > 0) {
              if (score > bestPhoneticScore) {
                bestPhoneticScore = score;
                canonicalMatches.length = 0;
                canonicalMatches.push(b);
              } else if (score === bestPhoneticScore) {
                canonicalMatches.push(b);
              }
            }
          }
        }
      }
    }
  }

  const nicknameMatches = resolveBeneficiaryNicknames(text, beneficiaries, vocabulary);
  const deduped = new Map<string, Beneficiary>();
  for (const match of [...canonicalMatches, ...nicknameMatches]) {
    deduped.set(match.id, match);
  }
  const matches = [...deduped.values()];

  if (matches.length === 0) return { status: 'none' };
  if (matches.length === 1) return { status: 'unique', beneficiary: matches[0]! };
  return { status: 'ambiguous', matches };
}

const DIRECT_NAME_CONNECTORS = new Set([
  'की', 'के', 'का', 'को', 'से', 'जी', 'वाली', 'वाले', 'वाला', 'घर', 'नंबर', 'देवी', 'मरीज', 'मरीज़', 'पति', 'नाम',
  'ki', 'ke', 'ka', 'ko', 'se', 'ji', 'wali', 'wale', 'wala', 'ghar', 'house', 'number', 'no', 'wife', 'of', 'devi', 'patient', 'husband', 'name',
].map((w) => normalizeText(w)));

/**
 * Resolves a bare spoken/typed beneficiary name (e.g. "मीना देवी", "Meena", "रमेश वाली सुनीता",
 * or a taught nickname) strictly when every non-connector token belongs to the matched patient(s).
 * Prevents unrelated sentences that happen to contain a name like "आशा" from hijacking navigation.
 */
export function resolveDirectBeneficiaryUtterance(
  rawText: string,
  beneficiaries: readonly Beneficiary[],
  vocabulary?: VocabularySnapshot,
): PatientMatchResult {
  const { text, tokens } = normalizeTranscript(rawText);
  if (!text || tokens.length === 0 || tokens.length > 6) return { status: 'none' };

  const match = resolveBeneficiaryQuery(rawText, beneficiaries, vocabulary);
  if (match.status === 'none') return match;

  const candidates = match.status === 'unique' ? [match.beneficiary] : match.matches;
  const candidateIds = new Set(candidates.map((b) => b.id));
  const allowedExact = new Set<string>();
  const allowedPhonetic = new Set<string>();
  const allowedHouses = new Set<string>();

  for (const b of candidates) {
    allowedHouses.add(normalizeText(b.householdLabel));
    for (const term of searchTermsFor(b)) {
      for (const word of term.split(/\s+/).filter(Boolean)) {
        allowedExact.add(word);
        const folded = foldHinglishPhonetic(word);
        if (folded.length >= 3) allowedPhonetic.add(folded);
      }
    }
  }
  for (const entry of vocabulary?.entries ?? []) {
    if (!entry.enabled || entry.target.kind !== 'beneficiary' || !candidateIds.has(entry.target.beneficiaryId)) continue;
    for (const rawAlias of [entry.alias, entry.normalizedAlias]) {
      for (const word of normalizeText(rawAlias).split(/\s+/).filter(Boolean)) {
        allowedExact.add(word);
        const folded = foldHinglishPhonetic(word);
        if (folded.length >= 3) allowedPhonetic.add(folded);
      }
    }
  }

  let matchedContentToken = false;
  for (const token of tokens) {
    const t = token.text;
    if (DIRECT_NAME_CONNECTORS.has(t)) continue;
    if (allowedExact.has(t)) { matchedContentToken = true; continue; }
    const folded = foldHinglishPhonetic(t);
    if (folded.length >= 3 && allowedPhonetic.has(folded)) { matchedContentToken = true; continue; }
    if (/^\d+$/.test(t) && allowedHouses.has(t)) { matchedContentToken = true; continue; }
    const parsedNum = parseNumber(t);
    if (parsedNum.status === 'parsed' && Number.isInteger(parsedNum.value) && allowedHouses.has(String(parsedNum.value))) {
      matchedContentToken = true;
      continue;
    }
    return { status: 'none' };
  }

  return matchedContentToken ? match : { status: 'none' };
}
