import type { SaveRejection, SaveRejectionCode } from '../domain/confirmation';
import type { FindingResolution, OptionalField } from '../domain/engineContracts';

type RequiredKey = 'bp' | 'monthsPregnant' | 'followUpDate';

export const reviewCopy = {
  optionalStep: 'चरण 3 / 3 · लक्षण और दवा',
  optionalHeading: 'लक्षण और दवा की जाँच',
  optionalEnglish: 'Symptoms and medicines',
  optionalHelp: 'जो नहीं बताया गया, वह “नहीं बताया गया” ही रहेगा। अस्पष्ट बातें नीचे साफ़ करें।',
  clarificationHeading: 'अस्पष्ट बातें',
  clarificationHelp: 'हर बात के लिए एक विकल्प चुनें। “पता नहीं” चुनने पर वह जानकारी अस्पष्ट ही रहेगी।',
  stillUnresolved: 'जानकारी अभी स्पष्ट नहीं है।',
  notesLabel: 'अतिरिक्त जानकारी',
  notesUpdate: 'अतिरिक्त जानकारी अपडेट करें',
  cancelEdit: 'रद्द करें',
  continue: 'आगे बढ़ें — अंतिम जाँच',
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
} as const;

/** Resolution buttons per optional field; each label is also the typed evidence sent to the controller. */
export const optionalChoices: Readonly<Record<OptionalField, ReadonlyArray<readonly [FindingResolution, string]>>> = {
  symptoms: [['present', 'हाँ, है'], ['absent', 'नहीं है'], ['unresolved', 'पता नहीं']],
  medicinesGiven: [['present', 'दी गई'], ['absent', 'नहीं दी गई'], ['unresolved', 'पता नहीं']],
};

export function optionalQuestion(field: OptionalField, label: string): string {
  return field === 'symptoms' ? `${label}: क्या यह लक्षण है?` : `${label}: क्या यह दवा दी गई?`;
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

function isRequiredKey(field: string | undefined): field is RequiredKey {
  return field === 'bp' || field === 'monthsPregnant' || field === 'followUpDate';
}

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
