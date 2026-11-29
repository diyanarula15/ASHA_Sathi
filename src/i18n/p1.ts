import { isISODate } from '../domain/date';
import type { CorrectionField, FieldResolutionKind, Visit } from '../domain/types';
import type { CorrectionErrorCode } from '../services/persistence/contracts';
import { formatDate, hi } from './index';
import { captureCopy, findingLabel } from './capture';
import { registerCopy } from './locale';

export const p1Copy = {
  anm: {
    correctionPendingBadge: 'सुधार लंबित',
    resubmittedBadge: 'स्थानीय सुधार सेव, सिंक बाकी',
    requestCorrectionToggle: 'सुधार माँगें',
    requestFormTitle: 'ASHA से सुधार या स्पष्टीकरण माँगें',
    requestFormNote: 'लाभार्थी की पहचान, मुलाक़ात की तारीख़ और ANC चरण नहीं बदले जा सकते।',
    selectFieldsLabel: 'किन जानकारियों में सुधार या स्पष्टीकरण चाहिए?',
    reasonLabel: 'सुधार का कारण (अनिवार्य)',
    reasonPlaceholder: 'जैसे: BP मान या लक्षण फिर से जाँचकर लिखें',
    submitRequest: 'सुधार अनुरोध भेजें',
    cancelRequest: 'रद्द करें',
    validationFieldsRequired: 'कम से कम एक जानकारी चुनें।',
    validationReasonRequired: 'सुधार का कारण लिखें।',
    requestSuccess: 'सुधार अनुरोध भेज दिया गया।',
    requestErrorFallback: 'सुधार अनुरोध नहीं भेजा जा सका। फिर कोशिश करें।',
    requestErrors: {
      CORRECTION_ALREADY_OPEN: 'इस मुलाक़ात पर पहले से एक सुधार अनुरोध खुला है।',
      VISIT_ALREADY_VERIFIED: 'सत्यापित मुलाक़ात पर सुधार अनुरोध नहीं खोला जा सकता।',
      RECORD_MISMATCH: 'मुलाक़ात का रिकॉर्ड बदल गया है। सूची से फिर खोलें।',
      STALE_GENERATION: 'डेमो सत्र बदल गया है। सूची से फिर खोलें।',
      INVALID_CORRECTION_REQUEST: 'कृपया सही जानकारी और सुधार का कारण भरें।',
      INVALID_CORRECTION_TIME: 'सुधार अनुरोध का समय सिंक समय से पहले का है।',
      VISIT_NOT_SYNCED: 'सिंक न हुई मुलाक़ात पर सुधार नहीं माँगा जा सकता।',
      STORAGE_WRITE_FAILED: 'सुधार अनुरोध सेव नहीं हो पाया। फिर कोशिश करें।',
    } as Partial<Record<CorrectionErrorCode, string>>,
    activeCorrectionTitle: 'सुधार अनुरोध सक्रिय है',
    statusRequested: 'सुधार माँगा गया',
    statusResubmitted: 'ASHA ने स्थानीय सुधार जमा किया (सिंक बाकी)',
    deliveredYes: 'ASHA तक पहुँच गया',
    deliveredNo: 'ऑफ़लाइन — ASHA तक पहुँचना बाकी',
    requestedFields: 'माँगी गई जानकारियाँ',
    reason: 'कारण',
    verifyBlockedByCorrection: 'सुधार अनुरोध खुला होने तक सत्यापन बंद है।',
    verifiedImmutableNotice: 'सत्यापित मुलाक़ात अंतिम है; इसे सुधार के लिए दोबारा नहीं खोला जा सकता।',
    revisionHistoryTitle: 'संशोधन इतिहास और सुधार विवरण',
    revisionTransition: (prev: number, next: number) => `संस्करण r${prev} → r${next}`,
    previousValue: 'पहले',
    revisedValue: 'नया',
    explanation: 'स्पष्टीकरण',
    fieldLabel: 'जानकारी',
  },
  resolutionKinds: {
    edited: 'बदला गया',
    confirmed_unchanged: 'बिना बदलाव के पुष्ट',
    kept_unknown: 'अज्ञात रखा गया',
  } as Readonly<Record<FieldResolutionKind, string>>,
  correctionReview: {
    heading: 'ANM सुधार समीक्षा',
    revisionBadge: (prev: number, next: number) => `r${prev} → r${next}`,
    encounterIdentity: 'मूल मुलाक़ात पहचान (अपरिवर्तनीय)',
    anmReason: 'ANM का कारण',
    previousLabel: 'पिछला मान',
    currentLabel: 'वर्तमान मान',
    resolvedBadge: 'समाधान हो गया',
    unresolvedBadge: 'समाधान बाकी',
    unchangedExplanationLabel: 'बिना बदलाव के पुष्टि का कारण लिखें',
    unchangedExplanationPlaceholder: 'जैसे: दोबारा नापने पर यही मान मिला',
    confirmUnchangedBtn: 'बिना बदलाव कारण सहित पुष्टि करें',
    explanationRequired: 'कृपया पहले स्पष्टीकरण लिखें।',
    blockerPrefix: 'सुधार समाधान बाकी:',
    editNotesLabel: 'अतिरिक्त जानकारी सुधारें',
    saveNotesBtn: 'अतिरिक्त जानकारी अपडेट करें',
    completeFieldConfirm: 'इस जानकारी की पुष्टि या सुधार पूरा करें।',
  },
  followUpRecovery: {
    heading: 'फॉलो-अप लिंक पुराना हो चुका है',
    body: 'मूल मुलाक़ात बदल गई है या यह फॉलो-अप पहले ही पूरा हो चुका है। आप इसे फॉलो-अप लिंक हटाकर सामान्य मुलाक़ात के रूप में सेव कर सकती हैं।',
    clearCta: 'फॉलो-अप लिंक हटाकर सामान्य मुलाक़ात सेव करें',
  },
  history: {
    revisionLabel: 'संस्करण',
    revisionShort: (rev: number) => `r${rev}`,
    correctionDelivered: 'सुधार माँगा गया (प्राप्त)',
    correctionResubmitted: 'स्थानीय सुधार सेव, सिंक बाकी',
    correctionPanelTitle: 'ANM सुधार अनुरोध',
    priorRevisionsSummary: (count: number) => `पिछले संशोधन (${count})`,
    revisedAt: 'सुधार समय',
  },
} as const;

registerCopy(p1Copy, {
  anm: {
    correctionPendingBadge: 'Correction requested',
    resubmittedBadge: 'Resubmitted locally, awaiting sync',
    requestCorrectionToggle: 'Request correction',
    requestFormTitle: 'Request correction or clarification from ASHA',
    requestFormNote: 'Beneficiary identity, visit date, and ANC stage cannot be changed.',
    selectFieldsLabel: 'Which fields need correction or clarification?',
    reasonLabel: 'Reason for correction (required)',
    reasonPlaceholder: 'e.g. Recheck BP reading or verify reported symptoms',
    submitRequest: 'Send correction request',
    cancelRequest: 'Cancel',
    validationFieldsRequired: 'Select at least one field.',
    validationReasonRequired: 'Enter a reason for the correction request.',
    requestSuccess: 'Correction request sent.',
    requestErrorFallback: 'Could not send correction request. Try again.',
    requestErrors: {
      CORRECTION_ALREADY_OPEN: 'A correction request is already open for this visit.',
      VISIT_ALREADY_VERIFIED: 'A verified visit cannot be reopened for correction.',
      RECORD_MISMATCH: 'This visit record changed. Reopen it from the list.',
      STALE_GENERATION: 'The demo session changed. Reopen from the list.',
      INVALID_CORRECTION_REQUEST: 'Select valid fields and enter a clear reason.',
      INVALID_CORRECTION_TIME: 'Correction timestamp cannot precede sync time.',
      VISIT_NOT_SYNCED: 'Only synced visits can receive correction requests.',
      STORAGE_WRITE_FAILED: 'Could not save the correction request. Try again.',
    },
    activeCorrectionTitle: 'Correction request in progress',
    statusRequested: 'Correction requested',
    statusResubmitted: 'Resubmitted locally by ASHA (awaiting sync)',
    deliveredYes: 'Delivered to ASHA',
    deliveredNo: 'Offline — not yet delivered to ASHA',
    requestedFields: 'Requested fields',
    reason: 'Reason',
    verifyBlockedByCorrection: 'Verification blocked while correction request is open.',
    verifiedImmutableNotice: 'Verified visits are final and cannot be reopened for correction.',
    revisionHistoryTitle: 'Revision history and correction provenance',
    revisionTransition: (prev: number, next: number) => `Revision r${prev} → r${next}`,
    previousValue: 'Previous',
    revisedValue: 'Revised',
    explanation: 'Explanation',
    fieldLabel: 'Field',
  },
  resolutionKinds: {
    edited: 'Edited',
    confirmed_unchanged: 'Confirmed unchanged',
    kept_unknown: 'Kept unknown',
  },
  correctionReview: {
    heading: 'ANM correction review',
    revisionBadge: (prev: number, next: number) => `r${prev} → r${next}`,
    encounterIdentity: 'Original encounter identity (immutable)',
    anmReason: 'ANM reason',
    previousLabel: 'Previous value',
    currentLabel: 'Current value',
    resolvedBadge: 'Resolved',
    unresolvedBadge: 'Needs resolution',
    unchangedExplanationLabel: 'Explain why this stays unchanged',
    unchangedExplanationPlaceholder: 'e.g. Rechecked value; matches recorded reading',
    confirmUnchangedBtn: 'Confirm Unchanged with Explanation',
    explanationRequired: 'Please enter an explanation first.',
    blockerPrefix: 'Correction resolution required:',
    editNotesLabel: 'Update additional details',
    saveNotesBtn: 'Save additional details',
    completeFieldConfirm: 'Complete confirmation or edit for this field.',
  },
  followUpRecovery: {
    heading: 'Follow-up link is stale',
    body: 'The source visit changed or this follow-up was already completed. You can save this as a regular visit without the follow-up link.',
    clearCta: 'Save as regular visit without follow-up link',
  },
  history: {
    revisionLabel: 'Revision',
    revisionShort: (rev: number) => `r${rev}`,
    correctionDelivered: 'Correction requested (delivered)',
    correctionResubmitted: 'Resubmitted locally, waiting sync',
    correctionPanelTitle: 'ANM correction request',
    priorRevisionsSummary: (count: number) => `Previous revisions (${count})`,
    revisedAt: 'Revised at',
  },
});

export function anmCorrectionErrorText(code: CorrectionErrorCode): string {
  return p1Copy.anm.requestErrors[code] ?? p1Copy.anm.requestErrorFallback;
}

export const ALLOWLISTED_CORRECTION_FIELDS: readonly CorrectionField[] = [
  'bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven', 'notes',
];

export function formatCorrectionFieldValue(visit: Visit, field: CorrectionField): string {
  switch (field) {
    case 'bp':
      return visit.bp.value ? `${visit.bp.value.systolic} / ${visit.bp.value.diastolic}` : hi.unknown;
    case 'monthsPregnant':
      return visit.monthsPregnant.value !== null ? `${visit.monthsPregnant.value} ${captureCopy.months}` : hi.unknown;
    case 'followUpDate':
      return visit.followUpDate.value
        ? (isISODate(visit.followUpDate.value) ? formatDate(visit.followUpDate.value) : visit.followUpDate.value)
        : hi.unknown;
    case 'symptoms':
      if (visit.symptoms.value === null) return hi.unknown;
      return visit.symptoms.value.length === 0 ? captureCopy.noSymptoms : visit.symptoms.value.map(findingLabel).join(', ');
    case 'medicinesGiven':
      if (visit.medicinesGiven.value === null) return hi.unknown;
      return visit.medicinesGiven.value.length === 0 ? captureCopy.noMedicines : visit.medicinesGiven.value.map(findingLabel).join(', ');
    case 'notes':
      return visit.notes.trim() ? visit.notes : hi.unknown;
  }
}
