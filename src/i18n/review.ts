import type { SaveRejection, SaveRejectionCode } from '../domain/confirmation';
import type { FindingResolution, OptionalField } from '../domain/engineContracts';
import { hindiOf, registerCopy } from './locale';

type RequiredKey = 'bp' | 'monthsPregnant' | 'followUpDate';

export const reviewCopy = {
  optionalStep: 'चरण 3 / 3 · लक्षण और दवा',
  optionalHeading: 'लक्षण और दवा की जाँच',
  optionalEnglish: 'Symptoms and medicines',
  optionalHelp: 'जो नहीं बताया गया, वह “नहीं बताया गया” ही रहेगा। अस्पष्ट बातें नीचे साफ़ करें।',
  missingMedicineQuestion: 'क्या कोई दवाई दी गई? दी हो तो बदलें चुनकर नाम और दी गई दवा बताइए। पता न हो तो इसे नहीं बताया गया रहने दें।',
  clarificationHeading: 'अस्पष्ट बातें',
  clarificationHelp: 'हर बात के लिए एक विकल्प चुनें। “पता नहीं” चुनने पर वह जानकारी अस्पष्ट ही रहेगी।',
  stillUnresolved: 'जानकारी अभी स्पष्ट नहीं है।',
  notesLabel: 'अतिरिक्त जानकारी',
  notesUpdate: 'अतिरिक्त जानकारी अपडेट करें',
  cancelEdit: 'रद्द करें',
  quickOptionsLabel: 'जल्दी चुनें',
  quickOptions: {
    symptoms: [
      { id: 'swelling', label: 'पैरों में सूजन', phrase: 'पैरों में सूजन है' },
      { id: 'headache', label: 'सिर दर्द', phrase: 'सिर दर्द है' },
      { id: 'fever', label: 'बुखार', phrase: 'बुखार है' },
      { id: 'bleeding', label: 'खून आना', phrase: 'खून आ रहा है' },
      { id: 'blurred_vision', label: 'धुंधला दिखना', phrase: 'धुंधला दिखता है' },
      { id: 'none', label: 'कोई लक्षण नहीं', phrase: 'कोई लक्षण नहीं', exclusive: true },
    ],
    medicinesGiven: [
      { id: 'ifa', label: 'IFA दे दिया', phrase: 'IFA दे दिया है' },
      { id: 'tt', label: 'TT लगा दिया', phrase: 'TT लगा दिया है' },
      { id: 'none', label: 'कोई दवा नहीं दी', phrase: 'कोई दवा नहीं दी', exclusive: true },
    ],
  } as Readonly<Record<OptionalField, ReadonlyArray<{ id: string; label: string; phrase: string; exclusive?: boolean }>>>,
  continue: 'आगे बढ़ें — अंतिम जाँच',
  handsFreeOptionalBanner: 'हैंड्स-फ़्री सहायक · अंतिम जाँच खुल रही है…',
  handsFreeCancel: 'रुकें',
  optionalUnresolved: 'अस्पष्ट जानकारी साफ़ करें या ‘पता नहीं’ चुनें।',

  finalStep: 'चरण 3 / 3 · अंतिम जाँच',
  finalHeading: 'अंतिम जाँच',
  finalEnglish: 'Final review',
  identityHeading: 'मरीज़ की पहचान',
  requiredHeading: 'ज़रूरी जानकारी',
  flagNote: 'यह डेमो समीक्षा संकेत है; मौजूदा रेफ़रल प्रक्रिया की जगह नहीं लेता।',
  ackHeading: 'पुष्टि से पहले जाँचें',
  acks: {
    identity: 'पहचान सही है',
    record: 'रिकॉर्ड सही है',
    optional: 'लक्षण/दवा जाँच ली',
    notes: 'अतिरिक्त जानकारी जाँच ली',
  },
  finalize: 'पुष्टि करके तैयार करें',
  finalizing: 'जानकारी तैयार हो रही है…',
  blockedHeading: 'अभी यह तैयार नहीं हो सकता:',
  genericReason: 'जानकारी की जाँच बाकी है।',
  repositoryFailed: 'जानकारी तैयार नहीं हो सकी। फिर कोशिश करें।',

  receiptStep: 'चरण 3 / 3 · तैयार',
  receiptHeading: 'मुलाक़ात की जानकारी तैयार है।',
  sessionOnly: 'यह जानकारी सिर्फ़ इस ऐप सत्र में रखी गई है। फ़ोन में स्थायी सेव और सिंक अभी उपलब्ध नहीं है।',
  patientHeading: 'मरीज़',
  visitId: 'मुलाक़ात ID',
  returnToday: 'आज की सूची पर जाएँ',
  shareSummary: 'सारांश शेयर / कॉपी करें',
  shareFlaggedSummary: 'ANM को सारांश शेयर / कॉपी करें',
  summaryCopied: 'सारांश कॉपी हो गया — WhatsApp या रजिस्टर में पेस्ट करें',
  summaryShared: 'सारांश शेयर हो गया',
  summaryShareFallback: 'नीचे से सारांश चुनकर कॉपी करें:',
  summaryTitle: 'ASHA Sathi · ANC मुलाक़ात सारांश (डेमो)',
  summaryFlagHeader: 'समीक्षा संकेत (ANM ध्यान दें)',
  summaryDisclaimer: 'केवल दस्तावेज़ी सारांश (डेमो डेटा) — यह निदान या रेफ़रल प्रक्रिया का विकल्प नहीं है।',
  symptomQuestion: (label: string) => `${label}: क्या यह लक्षण है?`,
  medicineQuestion: (label: string) => `${label}: क्या यह दवा दी गई?`,
} as const;

registerCopy(reviewCopy, {
  optionalStep: 'Step 3 / 3 · Symptoms and medicines',
  optionalHeading: 'Check symptoms and medicines',
  optionalEnglish: 'Symptoms and medicines',
  optionalHelp: 'Anything not reported stays “Not reported”. Clear unclear items below.',
  missingMedicineQuestion: 'Was any medicine given? If so, choose Edit and state its name and administration. If unknown, leave it not reported.',
  clarificationHeading: 'Unclear items',
  clarificationHelp: 'Choose one option for each item. If you choose “Not sure”, the item stays unclear.',
  stillUnresolved: 'Details are still unclear.',
  notesLabel: 'Additional details',
  notesUpdate: 'Update additional details',
  cancelEdit: 'Cancel',
  quickOptionsLabel: 'Quick select',
  quickOptions: {
    symptoms: [
      { id: 'swelling', label: 'Foot swelling', phrase: 'Swelling in feet' },
      { id: 'headache', label: 'Headache', phrase: 'Headache' },
      { id: 'fever', label: 'Fever', phrase: 'Fever' },
      { id: 'bleeding', label: 'Bleeding', phrase: 'Bleeding' },
      { id: 'blurred_vision', label: 'Blurred vision', phrase: 'Blurred vision' },
      { id: 'none', label: 'No symptoms', phrase: 'No symptoms', exclusive: true },
    ],
    medicinesGiven: [
      { id: 'ifa', label: 'IFA given', phrase: 'IFA given' },
      { id: 'tt', label: 'TT given', phrase: 'TT given' },
      { id: 'none', label: 'No medicines given', phrase: 'No medicines given', exclusive: true },
    ],
  },
  continue: 'Continue — final check',
  handsFreeOptionalBanner: 'Hands-free assistant · opening final check…',
  handsFreeCancel: 'Stop',
  optionalUnresolved: 'Clear unclear items or choose “Not sure”.',
  finalStep: 'Step 3 / 3 · Final check',
  finalHeading: 'Final check',
  finalEnglish: 'Final review',
  identityHeading: 'Patient identity',
  requiredHeading: 'Required details',
  flagNote: 'This is a demo review signal; it does not replace the existing referral process.',
  ackHeading: 'Check before confirming',
  acks: {
    identity: 'Identity is correct',
    record: 'Record is correct',
    optional: 'Symptoms and medicines checked',
    notes: 'Additional details checked',
  },
  finalize: 'Confirm and prepare',
  finalizing: 'Preparing details…',
  blockedHeading: 'Cannot be prepared yet:',
  genericReason: 'Details still need checking.',
  repositoryFailed: 'Could not prepare the details. Try again.',
  receiptStep: 'Step 3 / 3 · Ready',
  receiptHeading: 'Visit details are ready.',
  sessionOnly: 'These details are kept only in this app session. Permanent saving and sync are not available on the phone yet.',
  patientHeading: 'Patient',
  visitId: 'Visit ID',
  returnToday: "Go to today's list",
  shareSummary: 'Share / copy summary',
  shareFlaggedSummary: 'Share / copy summary for ANM',
  summaryCopied: 'Summary copied — ready to paste in WhatsApp or register',
  summaryShared: 'Summary shared',
  summaryShareFallback: 'Select and copy the summary below:',
  summaryTitle: 'ASHA Sathi · ANC Visit Summary (Demo)',
  summaryFlagHeader: 'Review alert (ANM attention)',
  summaryDisclaimer: 'Documentation summary only (demo data) — not a diagnosis or replacement for referral protocols.',
  symptomQuestion: (label: string) => `${label}: Is this a symptom?`,
  medicineQuestion: (label: string) => `${label}: Was this medicine given?`,
});

/** Resolution buttons per optional field; each label is also the typed evidence sent to the controller. */
export const optionalChoices: Readonly<Record<OptionalField, ReadonlyArray<readonly [FindingResolution, string]>>> = {
  symptoms: [['present', 'हाँ, है'], ['absent', 'नहीं है'], ['unresolved', 'पता नहीं']],
  medicinesGiven: [['present', 'दी गई'], ['absent', 'नहीं दी गई'], ['unresolved', 'पता नहीं']],
};

registerCopy(optionalChoices, {
  symptoms: [['present', 'Yes, it is'], ['absent', 'No, it is not'], ['unresolved', 'Not sure']],
  medicinesGiven: [['present', 'Given'], ['absent', 'Not given'], ['unresolved', 'Not sure']],
});

/** The Hindi label of a choice, which is what the controller parses as typed evidence. */
export function hindiChoiceLabel(field: OptionalField, resolution: FindingResolution): string | undefined {
  return hindiOf(optionalChoices)[field].find(([hindiResolution]) => hindiResolution === resolution)?.[1];
}

export function optionalQuestion(field: OptionalField, label: string): string {
  return field === 'symptoms' ? reviewCopy.symptomQuestion(label) : reviewCopy.medicineQuestion(label);
}

const requiredCopy: Record<'missing' | 'unconfirmed' | 'invalid' | 'ambiguous' | 'mismatch', Record<RequiredKey, string>> = {
  missing: {
    bp: 'BP भरना बाकी है।',
    monthsPregnant: 'गर्भावस्था के महीने भरना बाकी है।',
    followUpDate: 'अगली मुलाक़ात की तारीख भरना बाकी है।',
  },
  unconfirmed: {
    bp: 'BP की पुष्टि बाकी है।',
    monthsPregnant: 'गर्भावस्था के महीनों की पुष्टि बाकी है।',
    followUpDate: 'अगली मुलाक़ात की तारीख की पुष्टि बाकी है।',
  },
  invalid: {
    bp: 'BP सही सीमा में नहीं है; दोबारा जाँचें।',
    monthsPregnant: 'गर्भावस्था के महीने सही सीमा में नहीं हैं; दोबारा जाँचें।',
    followUpDate: 'अगली मुलाक़ात की तारीख सही नहीं है; दोबारा जाँचें।',
  },
  ambiguous: {
    bp: 'BP में एक से ज़्यादा मान मिले हैं; सही मान चुनें।',
    monthsPregnant: 'गर्भावस्था के महीनों में एक से ज़्यादा मान मिले हैं; सही मान चुनें।',
    followUpDate: 'अगली मुलाक़ात की तारीख में एक से ज़्यादा मान मिले हैं; सही मान चुनें।',
  },
  mismatch: {
    bp: 'BP की पुष्टि दोबारा करें।',
    monthsPregnant: 'गर्भावस्था के महीनों की पुष्टि दोबारा करें।',
    followUpDate: 'अगली मुलाक़ात की तारीख की पुष्टि दोबारा करें।',
  },
};

registerCopy(requiredCopy, {
  missing: {
    bp: 'BP still needs to be entered.',
    monthsPregnant: 'Months of pregnancy still need to be entered.',
    followUpDate: 'Next visit date still needs to be entered.',
  },
  unconfirmed: {
    bp: 'BP still needs confirmation.',
    monthsPregnant: 'Months of pregnancy still need confirmation.',
    followUpDate: 'Next visit date still needs confirmation.',
  },
  invalid: {
    bp: 'BP is not within the valid range; check again.',
    monthsPregnant: 'Months of pregnancy are not within the valid range; check again.',
    followUpDate: 'Next visit date is not valid; check again.',
  },
  ambiguous: {
    bp: 'More than one BP value was found; choose the correct one.',
    monthsPregnant: 'More than one value for months of pregnancy was found; choose the correct one.',
    followUpDate: 'More than one next visit date was found; choose the correct one.',
  },
  mismatch: {
    bp: 'Confirm the BP again.',
    monthsPregnant: 'Confirm the months of pregnancy again.',
    followUpDate: 'Confirm the next visit date again.',
  },
});

const otherCopy: Partial<Record<SaveRejectionCode, string>> = {
  OPTIONAL_FIELD_UNRESOLVED: 'लक्षण/दवा की अस्पष्ट जानकारी साफ़ करें।',
  OPTIONAL_FIELD_INVALID: 'लक्षण/दवा की जानकारी फिर से जाँचें।',
  OPTIONAL_FIELD_UNCONFIRMED: 'लक्षण/दवा की जाँच दोबारा करें।',
  FINAL_IDENTITY_ACK_REQUIRED: 'पहचान सही है, यह चुनना बाकी है।',
  FINAL_RECORD_ACK_REQUIRED: 'रिकॉर्ड सही है, यह चुनना बाकी है।',
  OPTIONAL_ACK_REQUIRED: 'लक्षण/दवा जाँच लेने की पुष्टि बाकी है।',
  NOTES_ACK_REQUIRED: 'अतिरिक्त जानकारी जाँच लेने की पुष्टि बाकी है।',
  FINAL_ACK_STALE: 'जानकारी बदल गई है; अंतिम पुष्टि फिर से करें।',
  IDENTITY_MISMATCH: 'मरीज़ की पहचान मेल नहीं खाती; मुलाक़ात फिर से चुनें।',
  INVALID_DRAFT: 'यह मुलाक़ात अभी अंतिम जाँच के लिए तैयार नहीं है।',
};

registerCopy(otherCopy, {
  OPTIONAL_FIELD_UNRESOLVED: 'Clear the unclear symptom or medicine details.',
  OPTIONAL_FIELD_INVALID: 'Check the symptom or medicine details again.',
  OPTIONAL_FIELD_UNCONFIRMED: 'Check the symptom or medicine details again.',
  FINAL_IDENTITY_ACK_REQUIRED: 'Identity is correct; this still needs to be ticked.',
  FINAL_RECORD_ACK_REQUIRED: 'Record is correct; this still needs to be ticked.',
  OPTIONAL_ACK_REQUIRED: 'Confirmation of checking symptoms and medicines is still pending.',
  NOTES_ACK_REQUIRED: 'Confirmation of checking additional details is still pending.',
  FINAL_ACK_STALE: 'Details have changed; confirm the final check again.',
  IDENTITY_MISMATCH: 'Patient identity does not match; choose the visit again.',
  INVALID_DRAFT: 'This visit is not ready for the final check yet.',
});

function isRequiredKey(field: string | undefined): field is RequiredKey {
  return field === 'bp' || field === 'monthsPregnant' || field === 'followUpDate';
}

export const reviewFlagReasons: Record<string, string> = {
  BP_REVIEW: 'BP सीमा तक पहुँचा',
  BLEEDING_REVIEW: 'खून आना बताया गया',
  BP_WITH_SYMPTOMS: 'बढ़े हुए BP के साथ सिरदर्द या धुंधला दिखना बताया गया',
  BP_WITH_HEADACHE_OR_BLURRED_VISION: 'बढ़े हुए BP के साथ सिरदर्द या धुंधला दिखना बताया गया',
};

registerCopy(reviewFlagReasons, {
  BP_REVIEW: 'BP reached threshold',
  BLEEDING_REVIEW: 'Bleeding reported',
  BP_WITH_SYMPTOMS: 'Elevated BP reported with headache or blurred vision',
  BP_WITH_HEADACHE_OR_BLURRED_VISION: 'Elevated BP reported with headache or blurred vision',
});

/** Hindi text for a domain rejection; null means the caller shows the generic line with the code. */
export function saveReasonText(reason: SaveRejection): string | null {
  const { code, field } = reason;
  if (isRequiredKey(field)) {
    switch (code) {
      case 'REQUIRED_FIELD_MISSING': return requiredCopy.missing[field];
      case 'REQUIRED_FIELD_UNCONFIRMED': return requiredCopy.unconfirmed[field];
      case 'REQUIRED_FIELD_INVALID': return requiredCopy.invalid[field];
      case 'REQUIRED_FIELD_AMBIGUOUS': return requiredCopy.ambiguous[field];
      case 'CONFIRMATION_MISMATCH': return requiredCopy.mismatch[field];
      default: break;
    }
  }
  return otherCopy[code] ?? null;
}
