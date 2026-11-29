import { normalizeText, normalizeTranscript } from './language/normalize';
import { parseNumber } from './language/numbers';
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

const NEGATION_TOKENS = new Set([
  'nahi', 'nahin', 'na', 'mat', 'dont', 'don', 'not', 'stop', 'never',
  'नहीं', 'नही', 'मत', 'ना',
].map((word) => normalizeText(word)));

const UNSAFE_WORDS = [
  'सत्यापित', 'verify', 'रीसेट', 'reset', 'anm', 'एएनएम', 'अनुमति वापस', 'revoke',
  'submit claim', 'क्लेम जमा', 'डेटा मिटा', 'role switch',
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
  { kind: 'follow_up_summary', phrases: ['आज किसका फॉलो अप', 'आज के फॉलो अप', 'आज का फॉलो अप', 'आज देय फॉलो अप', 'कितने फॉलो अप बाकी', 'कौन से फॉलो अप', 'फॉलो अप दिखाओ', 'फॉलो अप सूची', 'फॉलो अप बताओ', 'अगली मुलाकात कब है', 'अगली मुलाक़ात कब है', 'देर हो गई वाली मुलाकातें', 'देर हो गई फॉलो अप', 'देर से फॉलो अप', 'आने वाले फॉलो अप', 'overdue follow up', 'follow up schedule', 'next follow up', 'follow ups due today', 'follow up due today', 'follow ups today', 'follow up today', 'today follow up', 'upcoming follow up', 'how many follow up', 'follow ups remaining', 'show follow up', 'aaj kiska follow up', 'aaj ka follow up', 'follow up dikhao', 'follow up batao', 'kitne follow up'] },
  { kind: 'patient_memory', phrases: ['पिछली मुलाकात', 'पिछली मुलाक़ात', 'पिछला रिकॉर्ड', 'इतिहास', 'history', 'previous visit', 'last visit', 'memory', 'pichhli mulakat', 'pichli mulakat', 'pichhla record', 'pichla record'] },
  { kind: 'select_patient', phrases: ['मुलाकात शुरू', 'मुलाक़ात शुरू', 'जांच शुरू', 'चुनो', 'खोलो', 'start visit', 'select', 'open visit', 'mulakat shuru', 'mulaqat shuru', 'visit shuru', 'kholo', 'chuno'] },
  { kind: 'navigate', phrases: ['आज की मुलाकात', 'आज की मुलाक़ात', 'होम दिखाओ', 'today screen', 'open today', 'show today', 'पिछली मुलाकातें', 'मेरी मुलाकातें', 'हिस्ट्री दिखाओ', 'open visits', 'visit history', 'show visits', 'क्लेम दिखाओ', 'दावा दिखाओ', 'क्लेम स्क्रीन', 'open claims', 'show claims', 'claims dikhao', 'history dikhao'] },
];

function stripFillerWords(normalized: string, extraPhrases: readonly string[]): string {
  let out = ` ${normalized} `;
  for (const phrase of [...extraPhrases].sort((a, b) => b.length - a.length)) {
    out = out.replaceAll(` ${normalizeText(phrase)} `, ' ');
  }
  const fillers = [
    'की', 'के', 'का', 'को', 'से', 'वाली', 'वाले', 'वाला', 'मेरी', 'मेरे', 'बताओ', 'बताइए', 'दिखाओ', 'दिखाइए', 'करो', 'करें', 'है', 'हैं',
    'ki', 'ke', 'ka', 'ko', 'se', 'wali', 'wale', 'wala', 'meri', 'mere', 'batao', 'dikhao', 'karo', 'hai', 'mulakat', 'mulaqat', 'shuru',
    'for', 'of', 'wife', 'the', 'show', 'tell', 'start', 'open', 'patient',
  ];
  for (const f of fillers) out = out.replaceAll(` ${normalizeText(f)} `, ' ');
  out = out.replace(/\s+[?.,!।]+\s+/g, ' ').replace(/^\s*[?.,!।]+\s*|\s*[?.,!।]+\s*$/g, '');
  return out.replace(/\s+/g, ' ').trim();
}

function normalizeFollowUpSpacing(text: string): string {
  return text
    .replaceAll(normalizeText('फॉलो-अप'), normalizeText('फॉलो अप'))
    .replaceAll(normalizeText('फॉलोअप'), normalizeText('फॉलो अप'))
    .replaceAll('follow - up', 'follow up')
    .replaceAll('followup', 'follow up');
}

/** Deterministic intent classification for explicit Voice Assistant commands. */
export function parseAssistantCommand(transcript: string): AssistantParseResult {
  const { text, tokens } = normalizeTranscript(transcript);
  if (!text) return { kind: 'unknown', reason: 'empty' };

  if (UNSAFE_WORDS.some((word) => text.includes(normalizeText(word)))) {
    return { kind: 'unknown', reason: 'unsafe' };
  }

  const wordList = tokens.map((token) => token.text);
  // Allow "क्यों नहीं" (claim blockers question) or isolated "do ..." without negation; reject "सेव मत करो", "don't save", "do not open".
  const hasBlockersQuestion = text.includes(normalizeText('क्यों नहीं')) || text.includes('not ready');
  const hasEnglishDoNot = wordList.some((w, i) => w === 'do' && wordList[i + 1] === 'not');
  const hasNegatedWord = wordList.some((w) => NEGATION_TOKENS.has(w));
  if (!hasBlockersQuestion && (hasNegatedWord || hasEnglishDoNot)) {
    return { kind: 'unknown', reason: 'negated' };
  }

  if (INTENT_RULES[0]!.phrases.some((p) => text === normalizeText(p) || wordList[0] === normalizeText(p))) {
    return { kind: 'intent', intent: { kind: 'cancel' } };
  }

  const matchText = normalizeFollowUpSpacing(text);
  const hits = new Set<AssistantIntent['kind']>();
  for (const rule of INTENT_RULES.slice(1)) {
    if (rule.phrases.some((p) => matchText.includes(normalizeFollowUpSpacing(normalizeText(p))))) hits.add(rule.kind);
  }

  // Disambiguate "पिछली मुलाकातें दिखाओ" (navigate -> visits) vs "<patient> की पिछली मुलाकात बताओ" (patient_memory)
  if (hits.has('navigate') && hits.has('patient_memory')) {
    if (text.includes(normalizeText('पिछली मुलाकातें')) || text.includes('visit history') || text.includes('open visits')) {
      hits.delete('patient_memory');
    } else {
      hits.delete('navigate');
    }
  }
  if (hits.has('request_review') && hits.has('select_patient')) hits.delete('select_patient');
  if (hits.has('open_correction') && hits.has('select_patient')) hits.delete('select_patient');
  if (hits.has('open_correction') && hits.has('patient_memory')) hits.delete('patient_memory');
  if (hits.has('select_patient') && hits.has('patient_memory')) hits.delete('select_patient');
  if (hits.has('select_patient') && hits.has('navigate')) hits.delete('select_patient');
  if (hits.has('claim_blockers') && hits.has('claim_count')) hits.delete('claim_count');
  if (hits.has('claim_blockers') && hits.has('navigate')) hits.delete('navigate');

  if (hits.size > 1) return { kind: 'unknown', reason: 'conflicting' };
  const kind = [...hits][0];
  if (!kind) return { kind: 'unknown', reason: 'unsupported' };

  if (kind === 'navigate') {
    if (text.includes(normalizeText('क्लेम')) || text.includes(normalizeText('दावा')) || text.includes('claim')) {
      return { kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } };
    }
    if (text.includes(normalizeText('मुलाकातें')) || text.includes('visits') || text.includes('history')) {
      return { kind: 'intent', intent: { kind: 'navigate', destination: 'visits' } };
    }
    return { kind: 'intent', intent: { kind: 'navigate', destination: 'today' } };
  }
  if (kind === 'patient_memory' || kind === 'select_patient') {
    const query = stripFillerWords(matchText, INTENT_RULES.find((r) => r.kind === kind)!.phrases);
    if (!query) return { kind: 'unknown', reason: 'unsupported' };
    return { kind: 'intent', intent: { kind, query } };
  }
  if (kind === 'open_correction') {
    const beneficiaryQuery = stripFillerWords(matchText, INTENT_RULES.find((r) => r.kind === 'open_correction')!.phrases);
    return { kind: 'intent', intent: { kind: 'open_correction', beneficiaryQuery } };
  }
  if (kind === 'follow_up_summary') {
    let filter: 'all' | 'overdue' | 'today' | 'upcoming' = 'all';
    if (matchText.includes(normalizeText('देर से')) || matchText.includes(normalizeText('देर हो गई')) || matchText.includes('overdue')) {
      filter = 'overdue';
    } else if (
      matchText.includes(normalizeText('आज किसका')) || matchText.includes(normalizeText('आज के'))
      || matchText.includes(normalizeText('आज का फॉलो')) || matchText.includes('due today')
      || matchText.includes('today follow') || matchText.includes('follow ups today') || matchText.includes('follow up today')
    ) {
      filter = 'today';
    } else if (matchText.includes(normalizeText('आने वाले')) || matchText.includes(normalizeText('आने वाली')) || matchText.includes('upcoming')) {
      filter = 'upcoming';
    }
    return { kind: 'intent', intent: { kind: 'follow_up_summary', filter } };
  }
  if (kind === 'correction_tasks') return { kind: 'intent', intent: { kind: 'correction_tasks' } };
  if (kind === 'next_due') return { kind: 'intent', intent: { kind: 'next_due' } };
  if (kind === 'remaining_visits') return { kind: 'intent', intent: { kind: 'remaining_visits' } };
  if (kind === 'daily_briefing') return { kind: 'intent', intent: { kind: 'daily_briefing' } };
  if (kind === 'claim_count') return { kind: 'intent', intent: { kind: 'claim_count' } };
  if (kind === 'claim_blockers') return { kind: 'intent', intent: { kind: 'claim_blockers' } };
  return { kind: 'intent', intent: { kind: 'request_review' } };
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
