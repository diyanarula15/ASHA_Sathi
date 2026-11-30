import type { MedicineCode, SymptomCode } from '../engineContracts';

function freezeAliases<K extends string>(aliases: Record<K, readonly string[]>): Readonly<Record<K, readonly string[]>> {
  for (const key of Object.keys(aliases) as K[]) Object.freeze(aliases[key]);
  return Object.freeze(aliases);
}

/** Supported aliases only; these do not establish broad dialect coverage. */
export const SYMPTOM_ALIASES = freezeAliases<SymptomCode>({
  swelling: ['soojan', 'sujan', 'सुजन', 'सूजन', 'swelling', 'स्वेलिंग', 'स्वैलिंग'],
  fever: ['bukhaar', 'bukhar', 'tav', 'बुखार', 'बुख़ार', 'ताव', 'fever', 'फीवर', 'फिवर'],
  headache: [
    'sir dard', 'sar dard', 'sirdard', 'sardard', 'sir mein dard', 'sar mein dard', 'matho dukhe',
    'सिर दर्द', 'सर दर्द', 'सिरदर्द', 'सरदर्द', 'सिर में दर्द', 'सर में दर्द', 'माथो दुखे',
    'headache', 'हेडेक', 'हेडएक',
  ],
  bleeding: [
    'bleeding', 'ब्लीडिंग', 'ब्लडिंग', 'khoon aana', 'khoon aaya', 'khoon aa raha', 'khoon aa raha hai',
    'blood aa raha', 'blood aa raha hai', 'khoon beh', 'khoon behna', 'रक्तस्राव', 'रक्त स्राव',
    'खून आना', 'खून आया', 'खून आ रहा', 'खून आ रहा है', 'खून जा रहा', 'खून बह',
  ],
  blurred_vision: [
    'aankhon ke aage dhundhla', 'ankhon ke aage dhundhla', 'dhundhla dikhna',
    'dhundhla dikhta', 'dhundhla dikh raha', 'blurred vision', 'blurry vision',
    'ब्लर्ड विजन', 'ब्लर्ड विज़न',
    'धुंधला दिखना', 'धुंधला दिखता', 'धुंधला दिखती', 'धुंधला दिख रहा', 'धुंधला दिख रही',
    'आंखों के आगे धुंधला', 'आँखों के आगे धुंधला', 'धुंधली नज़र', 'धुंधली नजर',
  ],
});

export const MEDICINE_ALIASES = freezeAliases<MedicineCode>({
  IFA: [
    'ifa', 'आईएफए', 'आई एफ ए', 'iron folic acid', 'iron and folic acid',
    'आयरन फोलिक एसिड', 'आयरन फोलिक ऐसिड', 'आयरन और फोलिक एसिड', 'आयरन और फोलिक ऐसिड',
    'आयरन फोलिक', 'आयरन की गोली',
    'आयरन की गोलियां', 'आयरन की गोलियाँ', 'आयरन गोली', 'आयरन टैबलेट',
    'iron ki goli', 'iron goli', 'आयरन दवा',
    'iron tablet', 'iron tablets', 'folic acid', 'फोलिक एसिड', 'फोलिक ऐसिड', 'फोलिक ऐसी',
  ],
  TT: [
    'tt', 'टीटी', 'टी टी', 'tetanus', 'टिटनेस', 'तितनेस', 'तिटनेस', 'तितनेश', 'टिटनस',
    'टीटी का टीका', 'टी टी का टीका', 'टीटी का तीका', 'टी टी का तीका',
    'टीटी इंजेक्शन', 'टी टी इंजेक्शन', 'tt का टीका', 'टिटनेस का टीका',
    'तितनेस का तीका', 'तिटनेस का टीका', 'तिटनेस का तीका', 'टिटनस का टीका',
    'tt ka teeka', 'tt teeka',
    'तिथि का टीका', 'तिथि का पहला टीका', 'तिथि का दूसरा टीका',
    'तीती का टीका', 'तीती का तीका', 'तिति का टीका', 'तिती का टीका', 'तिती का तीका',
    'टिट का टीका', 'तित का टीका', 'तित का दूसरा टीका',
  ],
});

export const MONTH_UNITS: readonly string[] = Object.freeze([
  'mahine', 'mahina', 'mahino', 'mahiney', 'महीने', 'महीना', 'महीनों', 'माह', 'month', 'months', 'मंथ', 'मंथ्स',
]);

export const BP_ANCHORS: readonly string[] = Object.freeze([
  'bp', 'b.p.', 'b.p', 'b p', 'बीपी', 'बी पी', 'बी.पी.', 'बी.पी',
  'blood pressure', 'ब्लड प्रेशर', 'ब्लडप्रेशर', 'रक्तचाप',
]);

export const FOLLOW_UP_ANCHORS: readonly string[] = Object.freeze([
  'follow-up', 'follow up', 'followup', 'फॉलो-अप', 'फॉलो अप',
  'अगली मुलाक़ात', 'अगली मुलाकात', 'अगली मुलाकद', 'agli mulakat',
  'agli mulaqat', 'agli baar', 'अगली बार', 'फिर मिलना', 'फिर मिलने', 'phir milna', 'phir milne',
  'dobara aana', 'दुबारा आना', 'दोबारा आना', 'review visit', 'रिव्यू विजिट', 'next visit',
  'नेक्स्ट विजिट', 'नेक्स्ट विज़िट', 'नेक्स्ट चेकअप', 'फॉलोअप', 'फॉलो अप',
  'come after', 'come back', 'return after', 'phir aana', 'फिर आना', 'वापस आना', 'अगली जांच', 'अगली जाँच',
  'agla checkup', 'अगला चेकअप', 'अगली चेकअप', 'next checkup', 'फिर जांच', 'फिर जाँच',
  'जांच के लिए', 'जाँच के लिए', 'उपकेंद्र में मिलते', 'बुलाया है', 'दोबारा जांच', 'दोबारा जाँच',
  'जाँच करानी', 'जांच करानी', 'चेकअप करना', 'चेकअप कराना', 'चेकअप के लिए', 'फॉलो अप करना', 'follow up karna',
]);
