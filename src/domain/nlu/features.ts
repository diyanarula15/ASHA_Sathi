import { toPhoneticTokens } from './transliterate';

const PUNCT_TOKEN_RE = /^[?.,!।;:'"()\-/]+$/;

/**
 * Extracts L2-normalized dual-script sublinear TF features (`1 + ln(tf)`):
 * - Original normalized script: word unigrams (`w:`), bigrams (`b:`), char 3/4-grams (`c3:`, `c4:`)
 * - Canonical phonetic Romanized script: word unigrams (`pw:`), bigrams (`pb:`), char 3/4-grams (`pc3:`, `pc4:`)
 *
 * Cross-script unification ensures Devanagari Hindi and Roman Hinglish share identical phonetic features.
 */
export function extractIntentFeatures(tokens: readonly string[]): Map<string, number> {
  const words = tokens
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !PUNCT_TOKEN_RE.test(t));

  const rawCounts = new Map<string, number>();
  const bump = (key: string) => {
    rawCounts.set(key, (rawCounts.get(key) ?? 0) + 1);
  };

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!;
    bump(`w:${w}`);
    if (i + 1 < words.length) {
      bump(`b:${w}_${words[i + 1]!}`);
    }
    const chars = Array.from(`^${w}$`);
    for (const n of [3, 4] as const) {
      if (chars.length < n) continue;
      for (let j = 0; j <= chars.length - n; j += 1) {
        bump(`c${n}:${chars.slice(j, j + n).join('')}`);
      }
    }
  }

  // Parallel canonical phonetic Roman representation (unifies Devanagari <-> Roman Hinglish)
  const phonetic = toPhoneticTokens(words);
  for (let i = 0; i < phonetic.length; i += 1) {
    const p = phonetic[i]!;
    bump(`pw:${p}`);
    if (i + 1 < phonetic.length) {
      bump(`pb:${p}_${phonetic[i + 1]!}`);
    }
    const chars = Array.from(`^${p}$`);
    for (const n of [3, 4] as const) {
      if (chars.length < n) continue;
      for (let j = 0; j <= chars.length - n; j += 1) {
        bump(`pc${n}:${chars.slice(j, j + n).join('')}`);
      }
    }
  }

  // Sublinear TF weighting + feature-family scaling, followed by L2 normalization
  const weighted = new Map<string, number>();
  let normSq = 0;
  for (const [key, count] of rawCounts.entries()) {
    const sublinear = 1 + Math.log(count);
    let scale = 0.55;
    if (key.startsWith('w:')) scale = 1.15;
    else if (key.startsWith('pw:')) scale = 1.25;
    else if (key.startsWith('b:')) scale = 0.85;
    else if (key.startsWith('pb:')) scale = 0.95;
    else if (key.startsWith('pc4:') || key.startsWith('c4:')) scale = 0.6;
    const val = sublinear * scale;
    weighted.set(key, val);
    normSq += val * val;
  }

  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (const [key, val] of weighted.entries()) {
      weighted.set(key, val * inv);
    }
  }
  return weighted;
}

const COMMON_STRIP_WORDS = new Set([
  // Hindi verbs, fillers, postpositions, and screen/action nouns
  'का', 'की', 'के', 'को', 'से', 'में', 'पर', 'लिए', 'वाला', 'वाली', 'वाले',
  'है', 'हैं', 'था', 'थी', 'थे', 'हो', 'हूं', 'हूँ', 'रहा', 'रही', 'रहे',
  'बताओ', 'बताइए', 'बता', 'बताने', 'दिखाओ', 'दिखाइए', 'दिखा', 'दिखाना',
  'सुनाओ', 'सुनाइए', 'सुना', 'पढ़ो', 'पढ़कर', 'खोलो', 'खोलिए', 'खोल', 'खोलना', 'खुल',
  'लगाओ', 'लगा', 'लाओ', 'चुनो', 'चुनना', 'चुन', 'करो', 'करें', 'करना', 'करनी', 'करने', 'करके',
  'शुरू', 'निकालो', 'निकालना', 'दर्ज', 'लिखनी', 'लिखना', 'लिखा', 'भरनी', 'भरना',
  'क्या', 'कौन', 'सी', 'सा', 'सारा', 'सारी', 'पूरा', 'पूरी', 'बारे', 'नाम', 'दो', 'दे', 'दिया', 'दिए', 'गया', 'गई',
  'बार', 'सबका', 'सबकी', 'सबके', 'सभी', 'मेरा', 'मेरी', 'मेरे',
  'चाहिए', 'मरीज', 'मरीज़', 'महिला', 'बहन', 'दीदी',
  'आज', 'अभी', 'अब', 'स्क्रीन', 'सामने', 'प्रोफाइल', 'पेज',
  // Hinglish / English equivalents
  'ka', 'ki', 'ke', 'ko', 'se', 'mein', 'me', 'par', 'pe', 'liye', 'wala', 'wali', 'wale',
  'hai', 'hain', 'tha', 'thi', 'the', 'ho', 'h', 'rha', 'rahi', 'raha',
  'batao', 'bataiye', 'bata', 'dikhao', 'dikha', 'dikhana', 'sunao', 'suna', 'padho',
  'kholo', 'khol', 'kholna', 'lagao', 'laga', 'lao', 'chuno', 'karo', 'karni', 'karna', 'karne', 'karke',
  'shuru', 'nikalo', 'nikalna', 'darj', 'likhni', 'likhna', 'bharni', 'bharna',
  'aaj', 'abhi', 'ab', 'screen', 'profile', 'page', 'today',
  'open', 'show', 'tell', 'read', 'recall', 'check', 'look', 'up', 'bring', 'pull', 'load',
  'pick', 'choose', 'select', 'switch', 'start', 'give', 'me', 'for', 'of', 'to', 'in', 'on',
  'the', 'a', 'an', 'please', 'what', 'happened', 'were', 'was', 'is', 'are', 'do', 'need', 'needed', 'patient', 'chahiye',
]);

const ENTITY_NOUNS_BY_INTENT: Record<'patient_memory' | 'select_patient' | 'open_correction', ReadonlySet<string>> = {
  patient_memory: new Set([
    'पुराना', 'पुरानी', 'पुराने', 'पिछला', 'पिछली', 'पिछले', 'पहले', 'बीती', 'बीता',
    'हाल', 'चाल', 'जांच', 'जाँच', 'चेकअप', 'मुलाकात', 'मुलाक़ात', 'विजिट', 'रिपोर्ट', 'पर्चा',
    'रिकॉर्ड', 'फाइल', 'इतिहास', 'ब्यौरा', 'नतीजा', 'नतीजे', 'जानकारी',
    'purana', 'purani', 'purane', 'pichhla', 'pichhli', 'pichhle', 'pehle', 'beeti',
    'haal', 'chal', 'janch', 'checkup', 'mulakat', 'mulaqat', 'visit', 'visits', 'report', 'parcha',
    'record', 'records', 'file', 'history', 'details', 'notes', 'vitals', 'readings', 'findings',
    'result', 'natija', 'jankari', 'old', 'previous', 'past', 'earlier', 'summary', 'status',
  ]),
  select_patient: new Set([
    'नया', 'नई', 'नए', 'ताजा', 'जांच', 'जाँच', 'चेकअप', 'मुलाकात', 'मुलाक़ात', 'विजिट',
    'पर्चा', 'फॉर्म', 'फार्म', 'केस', 'फाइल', 'रिकॉर्ड', 'एंट्री', 'मरीज', 'मरीज़',
    'naya', 'nayi', 'naye', 'new', 'janch', 'checkup', 'mulakat', 'mulaqat', 'visit', 'visits',
    'parcha', 'form', 'case', 'file', 'record', 'entry', 'patient',
  ]),
  open_correction: new Set([
    'सुधार', 'सुधारने', 'सुधारनी', 'सुधरने', 'गलती', 'त्रुटि', 'बदलाव', 'एडिट', 'सही', 'ठीक', 'गलत',
    'वापस', 'लौटाया', 'लौटाई', 'लौटाए', 'आया', 'आई', 'हुआ', 'हुई',
    'फॉर्म', 'फार्म', 'फाइल', 'रिकॉर्ड', 'केस', 'मुलाकात', 'विजिट', 'पर्चा',
    'sudhar', 'sudharna', 'sudharne', 'galti', 'badlav', 'edit', 'edits', 'modify', 'fix',
    'correct', 'correction', 'sahi', 'thik', 'galat', 'wapas', 'returned', 'flagged',
    'form', 'file', 'record', 'case', 'visit', 'parcha',
  ]),
};

const NON_ENTITY_WORDS = new Set([
  'दवा', 'दवाई', 'गोली', 'गोलियां', 'इंजेक्शन', 'टीका', 'इलाज', 'बुखार', 'सूजन', 'दर्द', 'खून', 'बीपी', 'तकलीफ',
  'medicine', 'tablet', 'prescribe', 'diagnose', 'treatment', 'fever', 'swelling', 'headache', 'bleeding', 'bp',
  'doctor', 'ambulance', 'hospital', 'अस्पताल', 'phone', 'call', 'whatsapp', 'password', 'certificate', 'pdf',
]);

const ENTITY_ACTION_CUES_BY_INTENT: Record<'patient_memory' | 'select_patient' | 'open_correction', ReadonlySet<string>> = {
  patient_memory: new Set([
    'बताओ', 'बताइए', 'बता', 'दिखाओ', 'दिखाइए', 'दिखा', 'सुनाओ', 'सुनाइए', 'सुना', 'पढ़ो', 'पढ़कर',
    'batao', 'bataiye', 'bata', 'dikhao', 'dikha', 'sunao', 'suna', 'padho',
    'show', 'tell', 'read', 'recall', 'check', 'look',
  ]),
  select_patient: new Set([
    'खोलो', 'खोलिए', 'खोल', 'खोलना', 'लगाओ', 'लगा', 'लाओ', 'चुनो', 'चुनना', 'चुन', 'शुरू', 'निकालो', 'निकालना', 'लिखनी', 'भरनी',
    'kholo', 'khol', 'kholna', 'lagao', 'laga', 'lao', 'chuno', 'shuru', 'nikalo', 'nikalna', 'likhni', 'bharni',
    'open', 'bring', 'pull', 'load', 'pick', 'choose', 'select', 'switch', 'start',
  ]),
  open_correction: new Set([
    'खोलो', 'खोलिए', 'खोल', 'खोलना', 'दिखाओ', 'दिखाइए', 'दिखा', 'बताओ', 'शुरू',
    'kholo', 'khol', 'kholna', 'dikhao', 'dikha', 'batao', 'shuru',
    'open', 'show', 'bring', 'pull', 'fix', 'edit', 'modify',
  ]),
};

/**
 * Extracts the residual beneficiary query string (name, husband name, household number, or ID)
 * for entity-bearing assistant intents (`patient_memory`, `select_patient`, `open_correction`).
 * Requires BOTH a non-empty beneficiary query AND at least one intent-specific framing noun/verb cue so
 * bare clarification fragments (`सुनीता देवी`, `रमेश वाली`, `घर 27`) and medical-advice queries always abstain.
 */
export function extractEntityQueryForIntent(
  tokens: readonly string[],
  label: 'patient_memory' | 'select_patient' | 'open_correction',
): string {
  const intentNouns = ENTITY_NOUNS_BY_INTENT[label];
  const actionCues = ENTITY_ACTION_CUES_BY_INTENT[label];
  const kept: string[] = [];
  let hasIntentFraming = false;
  for (const raw of tokens) {
    const t = raw.trim();
    if (!t || PUNCT_TOKEN_RE.test(t)) continue;
    if (intentNouns.has(t) || actionCues.has(t)) {
      hasIntentFraming = true;
      continue;
    }
    if (COMMON_STRIP_WORDS.has(t) || NON_ENTITY_WORDS.has(t)) continue;
    kept.push(t);
  }
  if (!hasIntentFraming) return '';
  return kept.join(' ').trim();
}
