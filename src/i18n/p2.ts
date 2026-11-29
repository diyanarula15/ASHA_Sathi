import type { Beneficiary, VocabularyTarget } from '../domain/types';
import {
  MAX_ALIAS_LENGTH, MAX_ALIAS_TOKENS, MAX_VOCABULARY_ENTRIES_PER_SCOPE,
  type VocabularyValidationErrorCode,
} from '../domain/vocabulary';
import type { PersistenceErrorCode } from '../services/persistence/contracts';
import { hi } from './index';
import { captureCopy } from './capture';
import { registerCopy } from './locale';
import { personName } from './names';

export type VocabularyCategory = VocabularyTarget['kind'];

export const p2Copy = {
  vocabulary: {
    heading: 'मेरे शब्द और उपनाम',
    subtitle: 'मुलाक़ात के आम शब्द और लाभार्थियों के स्थानीय उपनाम इस ब्राउज़र में जोड़ें।',
    scopeLabel: 'सक्रिय डेमो प्रोफ़ाइल क्षेत्र',
    scopeValue: (scopeId: string) => scopeId,
    scopeNote: (scopeId: string) =>
      `यह शब्द सूची केवल इस ब्राउज़र की स्थानीय डेमो प्रोफ़ाइल (${scopeId}) के लिए है और “डेमो रीसेट करें” से हट जाती है।`,
    honestSpeechTitle: 'यह कैसे काम करता है',
    honestSpeechNote:
      'यह आवाज़ पहचान के बाद स्थानीय स्तर पर पक्का शब्द और पहचान मिलान करता है — यह किसी मॉडल की ट्रेनिंग या आवाज़ अनुकूलन नहीं है। समर्थित ब्राउज़र में सीमित चिकित्सा उच्चारण संकेत वैकल्पिक/प्रायोगिक हैं (लाभार्थी उपनाम कभी बाहर नहीं भेजे जाते)।',
    entryCount: (count: number, max: number) => `${count} / ${max} शब्द सहेजे गए`,
    limitBanner: `अधिकतम ${MAX_VOCABULARY_ENTRIES_PER_SCOPE} शब्दों की सीमा पूरी हो गई है। नया शब्द जोड़ने से पहले कोई पुरानी प्रविष्टि हटाएँ।`,
    teachButton: 'नया शब्द सिखाएँ',
    addFormTitle: 'नया शब्द या उपनाम सिखाएँ',
    editFormTitle: 'सहेजा गया शब्द संपादित करें',
    aliasLabel: 'बोला या लिखा जाने वाला शब्द / उपनाम',
    aliasPlaceholder: 'जैसे: कमजोरी या मासी',
    normalizedPreview: (normalized: string) => `मानक रूप: ${normalized}`,
    speakWord: 'बोलकर भरें',
    stopListening: 'सुनना रोकें',
    listening: 'सुन रहे हैं… शब्द या उपनाम बोलें',
    voiceConsentNeeded: 'बोलकर शब्द भरने के लिए आवाज़ की अनुमति आवश्यक है। नीचे लिखकर भी जोड़ सकती हैं।',
    allowConsent: 'आवाज़ की अनुमति दें',
    voiceOffline: 'ऑफ़लाइन होने के कारण लाइव आवाज़ बंद है। आप नीचे लिखकर शब्द सिखा सकती हैं।',
    voiceDenied: 'माइक की अनुमति नहीं मिली है। आप नीचे लिखकर शब्द सिखा सकती हैं।',
    voiceUnavailable: 'लाइव आवाज़ अभी उपलब्ध नहीं है। आप नीचे लिखकर शब्द सिखा सकती हैं।',
    voiceNoSpeech: 'कोई स्पष्ट शब्द नहीं सुना गया। फिर बोलें या नीचे लिखें।',
    voicePopulatedHint: 'सुना गया शब्द नीचे भर दिया गया है — सहेजने से पहले इसे जाँचें या सुधारें।',
    categoryLabel: 'श्रेणी चुनें',
    categories: {
      symptom: 'लक्षण',
      medicine: 'दवा',
      beneficiary: 'लाभार्थी उपनाम',
      hint: 'उच्चारण संकेत',
    } as Record<VocabularyCategory, string>,
    targetLabel: 'सटीक अर्थ / लक्ष्य चुनें',
    noBeneficiariesOption: 'कोई लाभार्थी उपलब्ध नहीं है',
    reviewStepButton: 'मानचित्रण जाँचें',
    reviewHeading: (alias: string, target: string) => `मानचित्रण जाँचें: ${alias} → ${target}`,
    reviewFutureNote: 'यह मानचित्रण केवल आगे के पाठ और आवाज़ मिलान पर लागू होगा; पहले से सेव मुलाक़ातें नहीं बदलेंगी।',
    saveButton: 'सहेजें',
    backToEditButton: 'फॉर्म में सुधारें',
    cancelButton: 'रद्द करें',
    duplicateInfo: 'यह शब्द पहले से इसी लक्ष्य के लिए सहेजा हुआ है — सहेजने पर दोहरी प्रविष्टि नहीं बनेगी।',
    sharedBeneficiaryWarning:
      'एक से ज़्यादा लाभार्थियों के लिए यही उपनाम है — मिलान के समय ऐप आपसे सही लाभार्थी चुनने को कहेगा।',
    emptyTitle: 'अभी कोई निजी शब्द नहीं जोड़ा गया है',
    emptyHelp: '‘नया शब्द सिखाएँ’ दबाकर स्थानीय शब्द या लाभार्थी उपनाम जोड़ें।',
    normalizedLabel: 'मानक रूप',
    activeBadge: 'सक्रिय',
    disabledBadge: 'बंद',
    editAction: 'संपादित करें',
    disableAction: 'बंद करें',
    enableAction: 'चालू करें',
    deleteAction: 'हटाएँ',
    savedNotice: 'शब्द सहेज लिया गया।',
    updatedNotice: 'शब्द अपडेट कर दिया गया।',
    alreadySavedNotice: 'यह शब्द पहले से सक्रिय रूप में सहेजा हुआ है।',
    toggledOffNotice: 'शब्द को आगे के मिलान के लिए बंद कर दिया गया।',
    toggledOnNotice: 'शब्द को आगे के मिलान के लिए चालू कर दिया गया।',
    deletedNotice: 'शब्द हटा दिया गया।',
    conflictExistingPrefix: 'पहले से सहेजी प्रविष्टि:',
    validationErrors: {
      EMPTY_ALIAS: 'पहले शब्द या उपनाम लिखें।',
      ALIAS_TOO_LONG: `शब्द ${MAX_ALIAS_LENGTH} अक्षरों से अधिक नहीं हो सकता।`,
      TOO_MANY_TOKENS: `अधिकतम ${MAX_ALIAS_TOKENS} शब्दों का छोटा वाक्यांश ही लिखें।`,
      MALFORMED_ALIAS: 'अक्षरों वाला वैध शब्द लिखें (केवल विराम या चिह्न नहीं)।',
      RESERVED_OR_NUMERIC: 'संख्याएँ, हाँ/नहीं, दिनांक, सामान्य शब्द और ऐप कमांड निजी शब्द के रूप में नहीं जोड़े जा सकते।',
      BUILTIN_COLLISION: 'यह शब्द पहले से ऐप के मुख्य चिकित्सा शब्दकोश में है और इसे बदला नहीं जा सकता।',
      INVALID_TARGET: 'कृपया सूची से मान्य लक्ष्य चुनें।',
      LIMIT_REACHED: `इस प्रोफ़ाइल में अधिकतम ${MAX_VOCABULARY_ENTRIES_PER_SCOPE} शब्द ही सहेजे जा सकते हैं।`,
      CONFLICTING_MAPPING: 'यह शब्द पहले से किसी दूसरे अर्थ या लक्ष्य के लिए सहेजा हुआ है।',
      OVERLAPPING_PHRASE: 'यह वाक्यांश पहले से सहेजे गए किसी दूसरे लक्षण या दवा के शब्द से टकराता है।',
    } as Record<VocabularyValidationErrorCode, string>,
    storageErrors: {
      STORAGE_WRITE_FAILED: 'शब्द सूची फ़ोन में सेव नहीं हो पाई। सहेजा गया शब्दकोश बिना बदलाव सुरक्षित है — फिर कोशिश करें।',
      STORAGE_UNAVAILABLE: 'स्थानीय स्टोरेज उपलब्ध नहीं है — शब्द सूची सहेजी नहीं जा सकी।',
      STORAGE_CHANGED: 'डेमो की जानकारी बदल गई है। ताज़ा सूची के साथ फिर कोशिश करें।',
      STALE_GENERATION: 'डेमो सत्र बदल गया है। ताज़ा सूची के साथ फिर कोशिश करें।',
      VOCABULARY_CONFLICT: 'शब्द सूची में बदलाव टकरा गया। फिर कोशिश करें।',
      VOCABULARY_INVALID: 'शब्द सूची की सीमा या मान जाँच में असफल रही।',
    } as Partial<Record<PersistenceErrorCode, string>>,
    storageErrorFallback: 'शब्द सूची फ़ोन में सेव नहीं हो पाई। सहेजा गया शब्दकोश बिना बदलाव सुरक्षित है।',
  },
} as const;

registerCopy(p2Copy, {
  vocabulary: {
    heading: 'My words & nicknames',
    subtitle: 'Teach local visit words and patient nicknames in this browser.',
    scopeLabel: 'Active demo profile scope',
    scopeValue: (scopeId: string) => scopeId,
    scopeNote: (scopeId: string) =>
      `This word list belongs only to this local browser demo profile (${scopeId}) and resets when demo data is reset.`,
    honestSpeechTitle: 'How this works',
    honestSpeechNote:
      'This uses deterministic local alias and identity matching after transcription — not model training or acoustic adaptation. Limited medical recognition hints may be used experimentally when supported by the browser (patient nicknames never leave the device).',
    entryCount: (count: number, max: number) => `${count} / ${max} words saved`,
    limitBanner: `Maximum limit of ${MAX_VOCABULARY_ENTRIES_PER_SCOPE} words reached. Delete an existing entry before adding a new one.`,
    teachButton: 'Teach word',
    addFormTitle: 'Teach a new word or nickname',
    editFormTitle: 'Edit saved word',
    aliasLabel: 'Spoken or typed word / nickname',
    aliasPlaceholder: 'e.g. weakness or masi',
    normalizedPreview: (normalized: string) => `Normalized form: ${normalized}`,
    speakWord: 'Speak word',
    stopListening: 'Stop listening',
    listening: 'Listening… speak the word or nickname',
    voiceConsentNeeded: 'Voice permission is needed to fill by speaking. You can still type the word below.',
    allowConsent: 'Allow voice',
    voiceOffline: 'Live voice is off while offline. You can still type the word below.',
    voiceDenied: 'Microphone permission was denied. You can still type the word below.',
    voiceUnavailable: 'Live voice is unavailable right now. You can still type the word below.',
    voiceNoSpeech: 'No clear word was heard. Speak again or type it below.',
    voicePopulatedHint: 'Recognized word placed in the text box — check or edit it before saving.',
    categoryLabel: 'Select category',
    categories: {
      symptom: 'Symptom',
      medicine: 'Medicine',
      beneficiary: 'Patient nickname',
      hint: 'Recognition hint',
    },
    targetLabel: 'Select canonical target',
    noBeneficiariesOption: 'No beneficiaries available',
    reviewStepButton: 'Review mapping',
    reviewHeading: (alias: string, target: string) => `Review mapping: ${alias} → ${target}`,
    reviewFutureNote: 'This mapping applies only to future text and speech matching; previously saved visits stay unchanged.',
    saveButton: 'Save',
    backToEditButton: 'Edit details',
    cancelButton: 'Cancel',
    duplicateInfo: 'This word is already saved for this exact target — saving will not create a duplicate entry.',
    sharedBeneficiaryWarning:
      'More than one beneficiary shares this nickname — the app will ask you to clarify which patient when matching.',
    emptyTitle: 'No custom words added yet',
    emptyHelp: 'Press “Teach word” to add a local word or patient nickname.',
    normalizedLabel: 'Normalized',
    activeBadge: 'Active',
    disabledBadge: 'Disabled',
    editAction: 'Edit',
    disableAction: 'Disable',
    enableAction: 'Enable',
    deleteAction: 'Delete',
    savedNotice: 'Word saved.',
    updatedNotice: 'Word updated.',
    alreadySavedNotice: 'This word is already saved and active.',
    toggledOffNotice: 'Word disabled for future matching.',
    toggledOnNotice: 'Word enabled for future matching.',
    deletedNotice: 'Word deleted.',
    conflictExistingPrefix: 'Existing saved entry:',
    validationErrors: {
      EMPTY_ALIAS: 'Enter a word or nickname first.',
      ALIAS_TOO_LONG: `Word must be ${MAX_ALIAS_LENGTH} characters or fewer.`,
      TOO_MANY_TOKENS: `Use a short phrase of at most ${MAX_ALIAS_TOKENS} words.`,
      MALFORMED_ALIAS: 'Enter a valid word containing letters (not symbols only).',
      RESERVED_OR_NUMERIC: 'Numbers, yes/no words, dates, generic words, and app commands cannot be used as custom aliases.',
      BUILTIN_COLLISION: 'This word is already in the built-in medical dictionary and cannot be overridden.',
      INVALID_TARGET: 'Select a valid target from the list.',
      LIMIT_REACHED: `At most ${MAX_VOCABULARY_ENTRIES_PER_SCOPE} entries can be saved in this profile.`,
      CONFLICTING_MAPPING: 'This word is already mapped to a different meaning or target.',
      OVERLAPPING_PHRASE: 'This phrase overlaps with another saved symptom or medicine alias.',
    },
    storageErrors: {
      STORAGE_WRITE_FAILED: 'Could not save the word list to storage. The saved dictionary remains untouched — try again.',
      STORAGE_UNAVAILABLE: 'Local storage is unavailable — could not save the word list.',
      STORAGE_CHANGED: 'Demo data changed. Try again with the refreshed list.',
      STALE_GENERATION: 'The demo session changed. Try again with the refreshed list.',
      VOCABULARY_CONFLICT: 'Word list update conflicted. Try again.',
      VOCABULARY_INVALID: 'Word list validation or limit check failed.',
    },
    storageErrorFallback: 'Could not save the word list. The saved dictionary remains untouched.',
  },
});

export function formatBeneficiaryOptionLabel(b: Beneficiary): string {
  return `${personName(b.name)} · ${hi.husband}: ${personName(b.husbandName)} · ${hi.house} ${b.householdLabel}`;
}

export function formatVocabularyTargetLabel(
  target: VocabularyTarget,
  beneficiaries: readonly Beneficiary[],
): string {
  switch (target.kind) {
    case 'symptom':
    case 'medicine':
      return captureCopy.findingLabels[target.code] ?? target.code;
    case 'beneficiary': {
      const beneficiary = beneficiaries.find((b) => b.id === target.beneficiaryId);
      return beneficiary ? formatBeneficiaryOptionLabel(beneficiary) : target.beneficiaryId;
    }
    case 'hint':
      return target.term;
  }
}

export function vocabularyValidationMessage(code: VocabularyValidationErrorCode): string {
  return p2Copy.vocabulary.validationErrors[code];
}

export function vocabularyStorageErrorMessage(code: PersistenceErrorCode): string {
  return p2Copy.vocabulary.storageErrors[code] ?? p2Copy.vocabulary.storageErrorFallback;
}
