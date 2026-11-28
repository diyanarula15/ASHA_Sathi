/** Generic vocabulary only: no patient context or expected numerical readings. */
export const MEDICAL_PHRASES = Object.freeze([
  'बीपी', 'ब्लड प्रेशर', 'BP', 'blood pressure', 'आई एफ ए', 'IFA', 'iron folic acid',
  'टी टी', 'TT', 'गर्भवती', 'महीने', 'सूजन', 'सिर दर्द', 'रक्तस्राव',
  'अगली मुलाकात', 'फॉलो अप', 'follow up', 'एक सौ', 'दो सौ',
]);

/** Experimental feature; absence or a rejecting setter must never prevent recording. */
export function applyMedicalPhrases(recognition: object): boolean {
  const scope = typeof window === 'undefined' ? undefined : window as unknown as {
    SpeechRecognitionPhrase?: new (phrase: string, boost: number) => unknown;
  };
  if (!('phrases' in recognition) || typeof scope?.SpeechRecognitionPhrase !== 'function') return false;
  try {
    const Phrase = scope.SpeechRecognitionPhrase;
    (recognition as { phrases: unknown[] }).phrases = MEDICAL_PHRASES.map((phrase) => new Phrase(phrase, 3));
    return true;
  } catch { return false; }
}
