import type { PersistedSnapshot } from '../services/persistence/contracts';
import type { MedicineCode, SymptomCode } from './engineContracts';
import { BP_ANCHORS, FOLLOW_UP_ANCHORS, MEDICINE_ALIASES, MONTH_UNITS, SYMPTOM_ALIASES } from './language/aliases';
import { normalizeText, normalizeTranscript } from './language/normalize';
import { parseNumber } from './language/numbers';
import type {
  Beneficiary, VocabularyEntry, VocabularySnapshot, VocabularyTarget,
} from './types';

export const MAX_VOCABULARY_ENTRIES_PER_SCOPE = 40;
export const MAX_ALIAS_LENGTH = 64;
export const MAX_ALIAS_TOKENS = 6;
export const MAX_RECOGNITION_HINTS = 16;
export const DEFAULT_VOCABULARY_SCOPE = 'local-demo';

export const APPROVED_MEDICAL_HINT_TERMS: readonly string[] = Object.freeze([
  'BP', 'blood pressure', 'बीपी', 'ब्लड प्रेशर',
  'IFA', 'iron folic acid', 'आई एफ ए', 'आयरन की गोली',
  'TT', 'टी टी', 'टिटनेस',
  'follow-up', 'अगली मुलाक़ात', 'महीने', 'सूजन', 'सिर दर्द', 'बुखार', 'रक्तस्राव', 'धुंधला दिखना',
]);

const RESERVED_SINGLE_TOKENS = new Set([
  // Confirmation, negation, and ambiguity cues
  'haan', 'han', 'ha', 'हाँ', 'हां', 'yes', 'ji', 'जी', 'sahi', 'सही', 'theek', 'thik', 'ठीक',
  'nahi', 'nahin', 'naheen', 'na', 'नहीं', 'नही', 'नहि', 'न', 'ना', 'not', 'no', 'galat', 'गलत', 'wrong',
  'shayad', 'शायद', 'maybe', 'possibly', 'unclear', 'ok', 'okay',
  // Dates, units, and BP separators
  'by', 'बटा', 'बाय', 'kal', 'कल', 'aaj', 'आज', 'parso', 'परसों', 'tomorrow', 'yesterday', 'today',
  'din', 'दिन', 'hafta', 'hafte', 'हफ्ता', 'हफ्ते', 'हफ़्ते', 'week', 'weeks', 'baad', 'बाद',
  // Generic administration / clinical words that must stay context-neutral
  'dawa', 'dawai', 'dawaiyan', 'दवा', 'दवाई', 'दवाइयां', 'दवाइयाँ', 'medicine', 'medicines',
  'goli', 'गोली', 'गोलियां', 'गोलियाँ', 'tablet', 'tablets',
  'lakshan', 'लक्षण', 'symptom', 'symptoms', 'dikkat', 'दिक्कत',
  'diya', 'di', 'diye', 'de', 'दिया', 'दी', 'दिए', 'दिये', 'दे', 'given',
  'laga', 'lagi', 'lagaya', 'lagayi', 'लगा', 'लगी', 'लगाया', 'लगवाया',
  'li', 'liya', 'ली', 'लिया', 'mila', 'mili', 'मिला', 'मिली',
  // Assistant commands and sensitive verbs
  'save', 'सेव', 'verify', 'सत्यापित', 'reset', 'रीसेट', 'anm', 'एएनएम', 'revoke', 'cancel', 'रद्द',
  'close', 'बंद', 'claim', 'claims', 'क्लेम', 'दावा', 'दावे', 'briefing', 'सारांश', 'साराश', 'summary',
  'open', 'खोलो', 'show', 'दिखाओ', 'tell', 'बताओ', 'सुनाओ', 'start', 'शुरू', 'select', 'चुनो',
  'follow', 'followup', 'फॉलोअप', 'फॉलो',
].map((word) => normalizeText(word)));

const RESERVED_MULTI_PHRASES = [
  'de diya', 'दे दिया', 'nahi diya', 'नहीं दिया', 'koi dawa', 'कोई दवा', 'koi lakshan', 'कोई लक्षण',
  'submit claim', 'क्लेम जमा', 'follow up', 'फॉलो अप', 'सेव करो', 'सत्यापित करें', 'अनुमति वापस',
].map((phrase) => normalizeTranscript(phrase).tokens.map((t) => t.text));

const BUILTIN_CLINICAL_TERMS: readonly string[] = Object.freeze([
  ...Object.values(SYMPTOM_ALIASES).flat(),
  ...Object.values(MEDICINE_ALIASES).flat(),
  ...BP_ANCHORS,
  ...FOLLOW_UP_ANCHORS,
  ...MONTH_UNITS,
]);

const BUILTIN_CLINICAL_TOKEN_SET = new Set(
  BUILTIN_CLINICAL_TERMS.map((phrase) => normalizeTranscript(phrase).tokens.map((t) => t.text).join(' ')),
);

const BUILTIN_HINTS_NORM_SET = new Set(APPROVED_MEDICAL_HINT_TERMS.map((t) => normalizeTranscript(t).tokens.map((tok) => tok.text).join(' ')));

export type VocabularyValidationErrorCode =
  | 'EMPTY_ALIAS'
  | 'ALIAS_TOO_LONG'
  | 'TOO_MANY_TOKENS'
  | 'MALFORMED_ALIAS'
  | 'RESERVED_OR_NUMERIC'
  | 'BUILTIN_COLLISION'
  | 'INVALID_TARGET'
  | 'LIMIT_REACHED'
  | 'CONFLICTING_MAPPING'
  | 'OVERLAPPING_PHRASE';

export type VocabularyValidationResult =
  | {
    ok: true;
    duplicate: boolean;
    normalizedAlias: string;
    existingEntry?: VocabularyEntry;
    sharedBeneficiaryCollision?: boolean;
  }
  | {
    ok: false;
    code: VocabularyValidationErrorCode;
    existingEntry?: VocabularyEntry;
  };

export function vocabularyScopeFor(profile: { ashaId: string } | null | undefined): string {
  const id = profile?.ashaId?.trim();
  return id || DEFAULT_VOCABULARY_SCOPE;
}

export function targetKey(target: VocabularyTarget): string {
  switch (target.kind) {
    case 'symptom': return `symptom:${target.code}`;
    case 'medicine': return `medicine:${target.code}`;
    case 'beneficiary': return `beneficiary:${target.beneficiaryId}`;
    case 'hint': return `hint:${normalizeText(target.term)}`;
  }
}

function tokenSliceContained(shorter: readonly string[], longer: readonly string[]): boolean {
  if (shorter.length === 0 || shorter.length > longer.length) return false;
  for (let i = 0; i <= longer.length - shorter.length; i += 1) {
    if (shorter.every((tok, idx) => longer[i + idx] === tok)) return true;
  }
  return false;
}

function isValidTarget(
  target: VocabularyTarget,
  beneficiaries: readonly Beneficiary[],
): boolean {
  switch (target.kind) {
    case 'symptom':
      return Object.hasOwn(SYMPTOM_ALIASES, target.code);
    case 'medicine':
      return Object.hasOwn(MEDICINE_ALIASES, target.code);
    case 'beneficiary':
      return beneficiaries.some((b) => b.id === target.beneficiaryId);
    case 'hint': {
      const norm = normalizeTranscript(target.term).tokens.map((t) => t.text).join(' ');
      return BUILTIN_HINTS_NORM_SET.has(norm);
    }
  }
}

export function validateVocabularyEntry(
  input: { alias: string; target: VocabularyTarget; editingEntryId?: string },
  existingEntries: readonly VocabularyEntry[],
  beneficiaries: readonly Beneficiary[],
): VocabularyValidationResult {
  const trimmed = input.alias.trim();
  if (!trimmed) return { ok: false, code: 'EMPTY_ALIAS' };
  if (trimmed.length > MAX_ALIAS_LENGTH) return { ok: false, code: 'ALIAS_TOO_LONG' };
  if (!isValidTarget(input.target, beneficiaries)) return { ok: false, code: 'INVALID_TARGET' };

  const norm = normalizeTranscript(trimmed);
  const tokens = norm.tokens.map((t) => t.text).filter((t) => t !== '/' && t !== '-' && t !== '.');
  if (tokens.length === 0 || !norm.tokens.some((t) => /\p{L}/u.test(t.text))) {
    return { ok: false, code: 'MALFORMED_ALIAS' };
  }
  if (tokens.length > MAX_ALIAS_TOKENS) return { ok: false, code: 'TOO_MANY_TOKENS' };

  // Reject digits, BP separators, numeric words, confirmation cues, commands, generic verbs
  if (norm.tokens.some((t) => /\d/.test(t.text) || t.text === '/' || RESERVED_SINGLE_TOKENS.has(t.text) || parseNumber(t.text).status === 'parsed')) {
    return { ok: false, code: 'RESERVED_OR_NUMERIC' };
  }
  if (RESERVED_MULTI_PHRASES.some((phrase) => tokenSliceContained(phrase, tokens))) {
    return { ok: false, code: 'RESERVED_OR_NUMERIC' };
  }

  const normalizedAlias = tokens.join(' ');
  const tKey = targetKey(input.target);
  const isClinical = input.target.kind === 'symptom' || input.target.kind === 'medicine';

  // Protect built-in clinical terms from ambiguous overriding
  if (isClinical && BUILTIN_CLINICAL_TOKEN_SET.has(normalizedAlias)) {
    return { ok: false, code: 'BUILTIN_COLLISION' };
  }

  const others = existingEntries.filter((entry) => entry.id !== input.editingEntryId);
  if (!input.editingEntryId && others.length >= MAX_VOCABULARY_ENTRIES_PER_SCOPE) {
    // Allow exact idempotent re-add even at limit
    const dup = others.find((entry) => entry.normalizedAlias === normalizedAlias && targetKey(entry.target) === tKey);
    if (dup) return { ok: true, duplicate: true, normalizedAlias, existingEntry: dup };
    return { ok: false, code: 'LIMIT_REACHED' };
  }

  let sharedBeneficiaryCollision = false;
  for (const existing of others) {
    if (existing.normalizedAlias === normalizedAlias) {
      if (targetKey(existing.target) === tKey) {
        return { ok: true, duplicate: true, normalizedAlias, existingEntry: existing };
      }
      if (input.target.kind === 'beneficiary' && existing.target.kind === 'beneficiary') {
        // Explicit multi-candidate nickname allowed safely via P0 clarification flow
        sharedBeneficiaryCollision = true;
        continue;
      }
      return { ok: false, code: 'CONFLICTING_MAPPING', existingEntry: existing };
    }
    if (isClinical && (existing.target.kind === 'symptom' || existing.target.kind === 'medicine')) {
      if (targetKey(existing.target) !== tKey) {
        const existingTokens = existing.normalizedAlias.split(' ').filter(Boolean);
        if (tokenSliceContained(tokens, existingTokens) || tokenSliceContained(existingTokens, tokens)) {
          return { ok: false, code: 'OVERLAPPING_PHRASE', existingEntry: existing };
        }
      }
    }
  }

  return { ok: true, duplicate: false, normalizedAlias, sharedBeneficiaryCollision };
}

export function selectActiveVocabulary(
  snapshot: PersistedSnapshot | null | undefined,
  scopeId: string,
): VocabularySnapshot {
  const vocab = snapshot?.vocabulary;
  const entries = vocab?.scopes?.[scopeId] ?? [];
  return Object.freeze({
    version: vocab?.version ?? 0,
    scopeId,
    entries: Object.freeze([...entries]),
  });
}

export function compileClinicalAliases(
  vocabulary?: VocabularySnapshot,
): {
  symptoms: Partial<Record<SymptomCode, readonly string[]>>;
  medicines: Partial<Record<MedicineCode, readonly string[]>>;
} {
  const symptoms: Partial<Record<SymptomCode, string[]>> = {};
  const medicines: Partial<Record<MedicineCode, string[]>> = {};
  if (!vocabulary) return { symptoms, medicines };
  for (const entry of vocabulary.entries) {
    if (!entry.enabled) continue;
    if (entry.target.kind === 'symptom') {
      const list = symptoms[entry.target.code] ?? [];
      list.push(entry.alias);
      symptoms[entry.target.code] = list;
    } else if (entry.target.kind === 'medicine') {
      const list = medicines[entry.target.code] ?? [];
      list.push(entry.alias);
      medicines[entry.target.code] = list;
    }
  }
  return { symptoms, medicines };
}

/** Only medical aliases and canonical medical hints leave for browser hints — never beneficiary nicknames. */
export function selectRecognitionHints(
  vocabulary?: VocabularySnapshot,
  context?: string,
): string[] {
  if (!vocabulary || vocabulary.entries.length === 0) return [];
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const entry of vocabulary.entries) {
    if (!entry.enabled) continue;
    if (entry.target.kind === 'beneficiary') continue;
    if (context === 'bp' || context === 'monthsPregnant' || context === 'followUpDate' || context === 'confirmation') {
      if (entry.target.kind !== 'hint') continue;
    } else if (context === 'symptoms' && entry.target.kind === 'medicine') {
      continue;
    } else if (context === 'medicinesGiven' && entry.target.kind === 'symptom') {
      continue;
    }
    const text = entry.target.kind === 'hint' ? entry.alias : entry.alias;
    const key = text.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    hints.push(key);
    if (hints.length >= MAX_RECOGNITION_HINTS) break;
  }
  return hints;
}

export function resolveBeneficiaryNicknames(
  normalizedQuery: string,
  beneficiaries: readonly Beneficiary[],
  vocabulary?: VocabularySnapshot,
): Beneficiary[] {
  if (!vocabulary || !normalizedQuery.trim()) return [];
  const queryNorm = normalizeTranscript(normalizedQuery).tokens.map((t) => t.text).join(' ');
  if (!queryNorm) return [];
  const queryTokens = queryNorm.split(' ');
  const matchedIds = new Set<string>();
  for (const entry of vocabulary.entries) {
    if (!entry.enabled || entry.target.kind !== 'beneficiary') continue;
    if (entry.normalizedAlias === queryNorm) {
      matchedIds.add(entry.target.beneficiaryId);
      continue;
    }
    const aliasTokens = entry.normalizedAlias.split(' ').filter(Boolean);
    if (aliasTokens.length > 0 && tokenSliceContained(aliasTokens, queryTokens)) {
      matchedIds.add(entry.target.beneficiaryId);
    }
  }
  return beneficiaries.filter((b) => matchedIds.has(b.id));
}
