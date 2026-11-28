import type { FindingContext, FindingStatus, Source } from '../domain/types';
import { registerCopy } from './locale';

export const captureCopy = {
  captureStep: 'चरण 1 / 3 · जानकारी लिखें',
  extractionStep: 'चरण 1 / 3 · जानकारी देखें',
  captureHeading: 'मुलाक़ात की जानकारी',
  extractedHeading: 'निकाली गई जानकारी',
  capturePrompt: 'बोलिए, जैसे ANM को बताती हैं।',
  microphone: 'बोलना शुरू करें',
  liveUnavailable: 'लाइव आवाज़ अभी उपलब्ध नहीं है',
  availableInputs: 'अभी नमूने या लिखी हुई जानकारी से आगे बढ़ें।',
  consentAvailableInputs: 'लाइव रिकॉर्डिंग अभी उपलब्ध नहीं है। नमूना और लिखकर भरना दोनों इस्तेमाल कर सकती हैं।',
  transcriptLabel: 'मुलाक़ात का विवरण लिखें',
  transcriptPlaceholder: 'केवल काल्पनिक जानकारी लिखें…',
  typed: 'लिखकर भरें',
  sample: 'नमूना चलाएँ',
  submit: 'जानकारी तैयार करें',
  processing: 'जानकारी तैयार हो रही है…',
  oneByOne: 'एक-एक जानकारी भरें',
  inputMode: 'इनपुट',
  inputHelp: 'हिंदी, रोमन हिंदी या दोनों में लिख सकती हैं।',
  submitHelp: 'लिखने के बाद ‘जानकारी तैयार करें’ दबाएँ।',
  candidateHelp: 'यह अभी निकाली गई जानकारी है। हर ज़रूरी संख्या और तारीख़ की पुष्टि करें।',
  continue: 'जानकारी की पुष्टि करें',
  changeTranscript: 'लिखे हुए विवरण पर लौटें',
  sourceText: 'स्रोत देखें',
  transcriptSource: 'मूल विवरण देखें',
  edit: 'बदलें',
  unknown: 'नहीं बताया गया',
  legacyAbsence: 'न होने की बात स्पष्ट रूप से बताई गई',
  noSymptoms: 'कोई लक्षण नहीं हैं',
  noMedicines: 'कोई दवा नहीं दी गई',
  notesRead: 'अतिरिक्त जानकारी पढ़ें',
  labels: {
    bp: 'ब्लड प्रेशर',
    monthsPregnant: 'गर्भावस्था',
    followUpDate: 'अगली मुलाक़ात',
    symptoms: 'लक्षण',
    medicinesGiven: 'दी गई दवाइयाँ',
    notes: 'अतिरिक्त जानकारी',
  },
  englishLabels: {
    bp: 'Blood pressure',
    monthsPregnant: 'Pregnancy duration',
    followUpDate: 'Follow-up date',
    symptoms: 'Symptoms',
    medicinesGiven: 'Medicines administered',
    notes: 'Additional notes',
  },
  months: 'महीने',
  findingLabels: {
    swelling: 'सूजन',
    fever: 'बुखार',
    headache: 'सिर दर्द',
    bleeding: 'खून आना',
    blurred_vision: 'धुंधला दिखना',
    IFA: 'IFA',
    TT: 'TT',
    all_symptoms_absent: 'सभी लक्षण',
    all_medicines_absent: 'सभी दवाइयाँ',
  } as Readonly<Record<string, string>>,
  errors: {
    EMPTY_INPUT: 'पहले मुलाक़ात का विवरण लिखें या नमूना चलाएँ।',
    NO_INFORMATION: 'जानकारी समझ नहीं आई। फिर कोशिश करें।',
    PARSE_FAILED: 'जानकारी तैयार नहीं हो पाई। फिर कोशिश करें।',
    INVALID_CORRECTION: 'जानकारी दोबारा जाँचें और सही मान भरें।',
    OPTIONAL_UNRESOLVED: 'स्पष्ट न हुई जानकारी पहले देखें।',
    FINALIZATION_BLOCKED: 'ज़रूरी जानकारी की पुष्टि बाकी है।',
    REPOSITORY_FAILED: 'जानकारी तैयार नहीं हो पाई। फिर कोशिश करें।',
  },
  editAria: (label: string) => `${label} बदलें`,
  evidenceAria: (label: string) => `${label} का स्रोत देखें`,
} as const;

registerCopy(captureCopy, {
  captureStep: 'Step 1 / 3 · Write details',
  extractionStep: 'Step 1 / 3 · Review details',
  captureHeading: 'Visit details',
  extractedHeading: 'Extracted details',
  capturePrompt: 'Speak as you would tell the ANM.',
  microphone: 'Start speaking',
  liveUnavailable: 'Live voice is not available right now',
  availableInputs: 'For now, continue with a sample or typed details.',
  consentAvailableInputs: 'Live recording is not available right now. You can use a sample or type the details.',
  transcriptLabel: 'Type the visit description',
  transcriptPlaceholder: 'Type only made-up information…',
  typed: 'Type it in',
  sample: 'Try a sample',
  submit: 'Prepare details',
  processing: 'Preparing details…',
  oneByOne: 'Fill in one by one',
  inputMode: 'Input',
  inputHelp: 'You can write in Hindi, Roman Hindi, or both.',
  submitHelp: 'After typing, press “Prepare details”.',
  candidateHelp: 'These details were just extracted. Confirm every important number and date.',
  continue: 'Confirm details',
  changeTranscript: 'Go back to the written description',
  sourceText: 'Show source',
  transcriptSource: 'Show original description',
  edit: 'Change',
  unknown: 'Not reported',
  legacyAbsence: 'Clearly stated as absent',
  noSymptoms: 'No symptoms',
  noMedicines: 'No medicines given',
  notesRead: 'Read additional details',
  labels: {
    bp: 'Blood pressure',
    monthsPregnant: 'Pregnancy',
    followUpDate: 'Next visit',
    symptoms: 'Symptoms',
    medicinesGiven: 'Medicines given',
    notes: 'Additional details',
  },
  englishLabels: {
    bp: 'Blood pressure',
    monthsPregnant: 'Pregnancy duration',
    followUpDate: 'Follow-up date',
    symptoms: 'Symptoms',
    medicinesGiven: 'Medicines administered',
    notes: 'Additional notes',
  },
  months: 'months',
  findingLabels: {
    swelling: 'Swelling',
    fever: 'Fever',
    headache: 'Headache',
    bleeding: 'Bleeding',
    blurred_vision: 'Blurred vision',
    IFA: 'IFA',
    TT: 'TT',
    all_symptoms_absent: 'All symptoms',
    all_medicines_absent: 'All medicines',
  },
  errors: {
    EMPTY_INPUT: 'Write the visit description or try a sample first.',
    NO_INFORMATION: 'Could not understand the details. Try again.',
    PARSE_FAILED: 'Could not prepare the details. Try again.',
    INVALID_CORRECTION: 'Check the details again and enter a valid value.',
    OPTIONAL_UNRESOLVED: 'Review the unclear details first.',
    FINALIZATION_BLOCKED: 'Confirmation of required details is still pending.',
    REPOSITORY_FAILED: 'Could not prepare the details. Try again.',
  },
  editAria: (label: string) => `Change ${label}`,
  evidenceAria: (label: string) => `Show source for ${label}`,
});

export const inputModeLabels: Readonly<Record<Source, string>> = {
  typed: 'लिखकर भरें',
  sample: 'नमूना',
  keypad: 'अंकों से भरा',
  browser: 'ब्राउज़र से आया पाठ',
};

registerCopy(inputModeLabels, {
  typed: 'Typed',
  sample: 'Sample',
  keypad: 'Entered with number pad',
  browser: 'Text from browser',
});

export const symptomStatusLabels: Readonly<Record<FindingStatus, string>> = {
  present: 'मौजूद बताया गया',
  absent: 'स्पष्ट रूप से नहीं है',
  ambiguous: 'स्पष्ट करना बाकी है',
  not_reported: 'वर्तमान जानकारी नहीं बताई गई',
  unresolved: 'जानकारी अभी स्पष्ट नहीं है',
};

registerCopy(symptomStatusLabels, {
  present: 'Reported as present',
  absent: 'Clearly not present',
  ambiguous: 'Needs clarification',
  not_reported: 'Not reported now',
  unresolved: 'Details not clear yet',
});

export const medicineStatusLabels: Readonly<Record<FindingStatus, string>> = {
  present: 'दी गई बताई गई',
  absent: 'स्पष्ट रूप से नहीं दी गई',
  ambiguous: 'स्पष्ट करना बाकी है',
  not_reported: 'दी जाने की जानकारी नहीं बताई गई',
  unresolved: 'जानकारी अभी स्पष्ट नहीं है',
};

registerCopy(medicineStatusLabels, {
  present: 'Reported as given',
  absent: 'Clearly not given',
  ambiguous: 'Needs clarification',
  not_reported: 'Not reported as given',
  unresolved: 'Details not clear yet',
});

export const findingContextLabels: Readonly<Record<FindingContext, string>> = {
  reported: '',
  negated: '',
  conditional: 'शर्त के साथ कही गई बात',
  hypothetical: 'संभावना की बात',
  discussion: 'सिर्फ़ चर्चा हुई',
  instruction: 'सिर्फ़ निर्देश बताया गया',
  planned: 'आगे की योजना बताई गई',
  historical: 'पहले की जानकारी',
  question: 'सवाल के रूप में कहा गया',
  uncertain: 'बात निश्चित नहीं है',
  contradictory: 'अलग-अलग बातें बताई गईं',
  alternative: 'एक से ज़्यादा विकल्प बताए गए',
  unspecified: 'स्थिति स्पष्ट नहीं बताई गई',
  clarified: 'अब स्पष्ट किया गया',
  acknowledged_unknown: 'अज्ञात रहने की बात स्वीकार की गई',
};

registerCopy(findingContextLabels, {
  reported: '',
  negated: '',
  conditional: 'Said with a condition',
  hypothetical: 'A possibility',
  discussion: 'Only discussed',
  instruction: 'Only an instruction was given',
  planned: 'Planned for later',
  historical: 'Earlier information',
  question: 'Said as a question',
  uncertain: 'Not certain',
  contradictory: 'Different things were said',
  alternative: 'More than one option was mentioned',
  unspecified: 'Status not clearly stated',
  clarified: 'Now clarified',
  acknowledged_unknown: 'Acknowledged as unknown',
});

export function findingLabel(concept: string): string {
  return captureCopy.findingLabels[concept] ?? concept;
}

export function editFieldLabel(label: string): string {
  return captureCopy.editAria(label);
}

export function evidenceLabel(label: string): string {
  return captureCopy.evidenceAria(label);
}
