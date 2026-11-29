import { normalizeText } from '../../domain/language/normalize';
import { MAX_RECOGNITION_HINTS } from '../../domain/vocabulary';

export type BoostedPhrase = Readonly<{ phrase: string; boost: number }>;

const entry = (phrase: string, boost: number): BoostedPhrase => Object.freeze({ phrase, boost });

/** Generic vocabulary only: no patient context or expected numerical readings. */
export const MEDICAL_PHRASES = Object.freeze([
  'बीपी', 'ब्लड प्रेशर', 'BP', 'blood pressure', 'आई एफ ए', 'IFA', 'iron folic acid',
  'टी टी', 'TT', 'गर्भवती', 'महीने', 'सूजन', 'सिर दर्द', 'रक्तस्राव',
  'अगली मुलाकात', 'फॉलो अप', 'follow up', 'एक सौ', 'दो सौ',
]);

const VISIT_SUMMARY_PHRASES: readonly BoostedPhrase[] = Object.freeze([
  entry('बीपी', 7),
  entry('ब्लड प्रेशर', 6),
  entry('BP', 7),
  entry('blood pressure', 5),
  entry('बाय', 7),
  entry('बटा', 7),
  entry('आई एफ ए', 7),
  entry('आईएफए', 7),
  entry('IFA', 7),
  entry('iron folic acid', 5),
  entry('आयरन की गोली', 6),
  entry('टी टी', 7),
  entry('TT', 7),
  entry('फॉलो अप', 6),
  entry('follow up', 5),
  entry('अगली मुलाक़ात', 6),
  entry('अगली मुलाकात', 5),
  entry('अगली जाँच', 6),
  entry('हफ्ते बाद', 6),
  entry('दिन बाद', 6),
  entry('महीने', 6),
  entry('गर्भवती', 6),
  entry('सूजन', 6),
  entry('सिर दर्द', 6),
  entry('बुखार', 6),
  entry('खून आना', 6),
  entry('रक्तस्राव', 5),
  entry('धुंधला दिखना', 6),
  entry('एक सौ', 6),
  entry('दो सौ', 6),
  entry('नब्बे', 5),
  entry('अस्सी', 5),
  entry('सत्तर', 5),
  entry('साठ', 5),
]);

/** Context-tailored phrase lists with higher boosts for Hindi/Hinglish ANC terms and acronyms. */
export const MEDICAL_PHRASES_BY_CONTEXT: Readonly<Record<string, readonly BoostedPhrase[]>> = Object.freeze({
  visit_summary: VISIT_SUMMARY_PHRASES,
  confirmation: Object.freeze([
    entry('हाँ', 7),
    entry('नहीं', 7),
    entry('जी हाँ', 6),
    entry('सही है', 6),
    entry('गलत है', 6),
    entry('बदलें', 6),
  ]),
  bp: Object.freeze([
    entry('बीपी', 7),
    entry('ब्लड प्रेशर', 6),
    entry('BP', 7),
    entry('बाय', 7),
    entry('बटा', 7),
    entry('एक सौ', 6),
    entry('दो सौ', 6),
    entry('नब्बे', 6),
    entry('अस्सी', 6),
    entry('सत्तर', 6),
  ]),
  monthsPregnant: Object.freeze([
    entry('महीने', 7),
    entry('महीना', 7),
    entry('गर्भवती', 6),
    entry('गर्भावस्था', 6),
    entry('सात', 6),
    entry('आठ', 6),
    entry('नौ', 6),
  ]),
  followUpDate: Object.freeze([
    entry('दिन बाद', 7),
    entry('हफ्ते बाद', 7),
    entry('महीने बाद', 6),
    entry('अगली मुलाक़ात', 6),
    entry('अगली जाँच', 6),
    entry('फॉलो अप', 6),
  ]),
  symptoms: Object.freeze([
    entry('सूजन', 7),
    entry('सिर दर्द', 7),
    entry('बुखार', 7),
    entry('खून आना', 7),
    entry('धुंधला दिखना', 6),
    entry('कोई लक्षण नहीं', 6),
  ]),
  medicinesGiven: Object.freeze([
    entry('आई एफ ए', 7),
    entry('आईएफए', 7),
    entry('IFA', 7),
    entry('आयरन की गोली', 6),
    entry('टी टी', 7),
    entry('TT', 7),
    entry('टीका लगा', 6),
    entry('दे दिया', 6),
    entry('नहीं दिया', 6),
  ]),
});

/** Experimental feature; absence or a rejecting setter must never prevent recording. */
export function applyMedicalPhrases(
  recognition: object,
  context?: string,
  extraHints?: readonly string[],
): boolean {
  const scope = typeof window === 'undefined' ? undefined : window as unknown as {
    SpeechRecognitionPhrase?: new (phrase: string, boost: number) => unknown;
  };
  if (!('phrases' in recognition) || typeof scope?.SpeechRecognitionPhrase !== 'function') return false;
  try {
    const Phrase = scope.SpeechRecognitionPhrase;
    const basePhrases = context && Object.hasOwn(MEDICAL_PHRASES_BY_CONTEXT, context)
      ? MEDICAL_PHRASES_BY_CONTEXT[context]!
      : MEDICAL_PHRASES_BY_CONTEXT.visit_summary!;
    const phrases: BoostedPhrase[] = [...basePhrases];
    if (extraHints?.length) {
      const seen = new Set(basePhrases.map(({ phrase }) => normalizeText(phrase)));
      let added = 0;
      for (const rawHint of extraHints) {
        if (added >= MAX_RECOGNITION_HINTS) break;
        const trimmed = rawHint.trim().replace(/\s+/g, ' ');
        const norm = normalizeText(trimmed);
        if (!trimmed || !norm || seen.has(norm)) continue;
        seen.add(norm);
        phrases.push(entry(trimmed, 6));
        added += 1;
      }
    }
    (recognition as { phrases: unknown[] }).phrases = phrases.map(({ phrase, boost }) => new Phrase(phrase, boost));
    return true;
  } catch { return false; }
}
