import type { MedicineCode, SymptomCode } from '../engineContracts';

function freezeAliases<K extends string>(aliases: Record<K, readonly string[]>): Readonly<Record<K, readonly string[]>> {
  for (const key of Object.keys(aliases) as K[]) Object.freeze(aliases[key]);
  return Object.freeze(aliases);
}

/** Supported aliases only; these do not establish broad dialect coverage. */
export const SYMPTOM_ALIASES = freezeAliases<SymptomCode>({
  swelling: ['soojan', 'sujan', 'सूजन'],
  fever: ['bukhaar', 'bukhar', 'tav', 'बुखार', 'बुख़ार', 'ताव'],
  headache: ['sir dard', 'sar dard', 'sir mein dard', 'sar mein dard', 'matho dukhe', 'सिर दर्द', 'सर दर्द', 'सिर में दर्द', 'माथो दुखे'],
  bleeding: ['bleeding', 'ब्लीडिंग', 'khoon aana', 'khoon aa raha', 'khoon aa raha hai', 'blood aa raha', 'blood aa raha hai', 'khoon beh', 'khoon behna', 'रक्तस्राव', 'खून आना', 'खून आ रहा', 'खून आ रहा है', 'खून बह'],
  blurred_vision: [
    'aankhon ke aage dhundhla', 'ankhon ke aage dhundhla', 'dhundhla dikhna',
    'धुंधला दिखना', 'आंखों के आगे धुंधला', 'आँखों के आगे धुंधला', 'धुंधली नज़र', 'धुंधली नजर',
  ],
});

export const MEDICINE_ALIASES = freezeAliases<MedicineCode>({
  IFA: ['ifa', 'आईएफए', 'आई एफ ए'],
  TT: ['tt', 'टीटी', 'टी टी'],
});

export const MONTH_UNITS: readonly string[] = Object.freeze([
  'mahine', 'mahina', 'mahino', 'mahiney', 'महीने', 'महीना', 'महीनों', 'month', 'months',
]);

export const BP_ANCHORS: readonly string[] = Object.freeze(['bp', 'बीपी', 'बी पी', 'blood pressure', 'ब्लड प्रेशर']);

export const FOLLOW_UP_ANCHORS: readonly string[] = Object.freeze([
  'follow-up', 'follow up', 'followup', 'फॉलो-अप', 'फॉलो अप',
  'अगली मुलाक़ात', 'अगली मुलाकात', 'agli mulakat',
]);
