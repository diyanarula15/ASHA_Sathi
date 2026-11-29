/**
 * Deterministic Hindi ASR spelling repair for read-only Voice Assistant NLU fallback.
 *
 * Rural Hindi speech transcribed by Faster-Whisper (`hindi-small`/`small`) or Web Speech
 * (`hi-IN`) frequently exhibits vowel-length drops (`ब्रीफिंग` -> `ब्रिफिंग`, `महीने` -> `महिने`),
 * retroflex/aspiration swaps (`सुधार` -> `सुदार`, `भत्ता` -> `भता`), and loanword splits
 * (`फॉलो अप` -> `फालो अप`/`फोलो आप`, `ओवरड्यू` -> `ओवर डु`).
 *
 * Guardrails:
 * - Used ONLY inside the read-only Voice Assistant NLU path; never mutates clinical
 *   transcripts, clinical parser inputs, or persisted evidence.
 * - Never alters numbers, patient names, or out-of-scope words like `दवा` (medicine).
 */

const PHRASE_REPAIRS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:फालो|फोलो|फॉलो)\s*(?:अप|आप)/g, 'फॉलो अप'],
  [/(?:ओवर|अवर)\s*(?:डु|ड्यू|ड्यु)/g, 'ओवरड्यू'],
  [/मान\s+देय/g, 'मानदेय'],
  [/होम\s*पेज/g, 'होम पेज'],
  [/ड्यू\s*लिस्ट/g, 'ड्यू लिस्ट'],
];

const TOKEN_REPAIRS: Readonly<Record<string, string>> = {
  ब्रिफिंग: 'ब्रीफिंग',
  ब्रीफींग: 'ब्रीफिंग',
  सारांस: 'सारांश',
  साराश: 'सारांश',
  कलेम: 'क्लेम',
  क्लैम: 'क्लेम',
  भता: 'भत्ता',
  बत्ता: 'भत्ता',
  बिजिट: 'विजिट',
  विजीट: 'विजिट',
  सक्रीन: 'स्क्रीन',
  स्करीन: 'स्क्रीन',
  रिकार्ड: 'रिकॉर्ड',
  रेकॉर्ड: 'रिकॉर्ड',
  फार्म: 'फॉर्म',
  सुदार: 'सुधार',
  सुदारो: 'सुधारो',
  सुदारने: 'सुधारने',
  करैक्शन: 'करेक्शन',
  करेक्सन: 'करेक्शन',
  महिने: 'महीने',
  तारीक: 'तारीख',
  ड्यु: 'ड्यू',
  रद: 'रद्द',
  पेंडींग: 'पेंडिंग',
};

/** Applies conservative Devanagari ASR spelling repair for Voice Assistant NLU understanding. */
export function repairHindiAsrForAssistant(normalizedText: string): string {
  if (!normalizedText) return '';
  let repaired = normalizedText;
  for (const [pattern, replacement] of PHRASE_REPAIRS) {
    repaired = repaired.replace(pattern, replacement);
  }
  const tokens = repaired.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const mapped = TOKEN_REPAIRS[tokens[i]!];
    if (mapped) tokens[i] = mapped;
  }
  return tokens.join(' ');
}
