import { describe, expect, it } from 'vitest';
import { normalizeTranscript } from '../../src/domain/language/normalize';
import {
  SAFE_FALLBACK_LABELS,
  classifyAssistantFallback,
  decodeMiniTransformer,
  extractEntityQueryForIntent,
  foldHinglishPhonetic,
  getBundledIntentModel,
  repairHindiAsrForAssistant,
  runMiniTransformer,
  scoreIntentModel,
  transliterateDevanagariWord,
  validateIntentModelArtifact,
} from '../../src/domain/nlu';

function classifyRaw(utterance: string) {
  const { text } = normalizeTranscript(utterance);
  const matchText = text
    .replace(/follow[\s-]+up(s?)/gi, 'follow up$1')
    .replace(/फॉलो[\s-]+अप/g, 'फॉलो अप');
  const tokens = matchText.split(/\s+/).filter(Boolean);
  return classifyAssistantFallback(matchText, tokens);
}

describe('ASHA-NLU v3 Standalone Module (100% Offline Pure-TS Mini-Transformer + Cross-Script NBSVM)', () => {
  it('validates the bundled v3 INT8 Mini-Transformer + NBSVM model and fails safely on corruption', () => {
    const model = getBundledIntentModel();
    expect(model.schemaVersion).toBe(3);
    expect(model.transformer?.architecture).toBe('albert_preln_mini_transformer_int8');
    expect(model.transformer?.nLayers).toBe(3);
    expect(model.transformer?.dModel).toBe(128);
    expect(model.transformer?.nHeads).toBe(4);
    expect(validateIntentModelArtifact(model)).toBe(true);
    expect(SAFE_FALLBACK_LABELS as readonly string[]).not.toContain('request_review');

    const decoded = decodeMiniTransformer(model.transformer!, model.labels.length);
    expect(decoded).not.toBeNull();
    const out = runMiniTransformer('आज के काम का सारांश बताओ', decoded!);
    expect(out).not.toBeNull();
    expect(out!.logits.length).toBe(model.labels.length);

    expect(validateIntentModelArtifact(null)).toBe(false);
    expect(validateIntentModelArtifact({ ...model, schemaVersion: 1 })).toBe(false);
    expect(validateIntentModelArtifact({ ...model, transformer: { ...model.transformer!, posEmb: 'AA==' } })).toBe(false);
    expect(scoreIntentModel('आज की रिपोर्ट सुनाओ', ['आज', 'की', 'रिपोर्ट', 'सुनाओ'], { broken: true }).status).toBe('invalid_model');
  });

  it('classifies unseen Hindi, Hinglish, English, and ASR-corrupted assistant commands', () => {
    const cases = [
      { text: 'मेरे पैसों का काम कहाँ रुका है?', intent: { kind: 'claim_blockers' } },
      { text: 'bhatta kyun fasa hua hai batao', intent: { kind: 'claim_blockers' } },
      { text: 'मेरा कितना मानदेय जुड़ गया है', intent: { kind: 'claim_count' } },
      { text: 'who should I visit first', intent: { kind: 'next_due' } },
      { text: 'आज और कितने घर बाकी बचे हैं', intent: { kind: 'remaining_visits' } },
      { text: 'आज के काम की पूरी रिपोर्ट पढ़ो', intent: { kind: 'daily_briefing' } },
      { text: 'कमला का पुराना हाल बताओ', intent: { kind: 'patient_memory', query: 'कमला' } },
      { text: 'रमेश वाली सुनीता का नया फॉर्म लगाओ', intent: { kind: 'select_patient', query: 'रमेश सुनीता' } },
      { text: 'पूजा के फॉर्म की गलती दिखाओ', intent: { kind: 'open_correction', beneficiaryQuery: 'पूजा' } },
      { text: 'ओवर डु फालो अप कौन से हैं', intent: { kind: 'follow_up_summary', filter: 'overdue' } },
      { text: 'भता वाली सक्रीन पर जाओ', intent: { kind: 'navigate', destination: 'claim' } },
    ] as const;

    for (const c of cases) {
      const pred = classifyRaw(c.text);
      expect(pred.status).toBe('accepted');
      expect(pred.intent).toEqual(c.intent);
    }
  });

  it('abstains cleanly on clinical dictations, polysemy traps, bare names, and out-of-scope queries', () => {
    for (const phrase of [
      'सात महीने की गर्भवती है BP 130/90 है',
      'पैरों में सूजन है IFA दे दिया है',
      'मरीज को कौन सी दवा लिखनी चाहिए',
      'दवाइयों की दुकान कहां है',
      'मेडिकल स्टोर से कौन सी दवा खरीदनी है',
      'मेरे बैंक खाते में पेंशन के पैसे आए क्या',
      'आज की तारीख क्या है कैलेंडर में देखो',
      'सुनीता का मोबाइल नंबर ढूंढ कर कॉल लगाओ',
      'सुनीता देवी',
      'घर 27',
    ]) {
      expect(classifyRaw(phrase).status).toBe('abstain');
    }
    expect(classifyRaw('सात महीने की गर्भवती है BP 130/90 है').reason).toBe('CLINICAL_READING_GUARD');
  });

  it('unifies cross-script Hindi/Hinglish phonetics, repairs ASR tokens safely, and enforces entity grounding', () => {
    expect(transliterateDevanagariWord('कमला')).toBe('kamla');
    expect(foldHinglishPhonetic('सुनिता')).toBe(foldHinglishPhonetic('सुनीता'));
    expect(foldHinglishPhonetic('रमेस')).toBe(foldHinglishPhonetic('रमेश'));
    expect(foldHinglishPhonetic('पुजा')).toBe(foldHinglishPhonetic('पूजा'));
    expect(repairHindiAsrForAssistant('ओवर डु फालो अप बताओ')).toBe('ओवरड्यू फॉलो अप बताओ');
    expect(repairHindiAsrForAssistant('दवाई की दुकान कहा है')).toBe('दवाई की दुकान कहा है');
    expect(extractEntityQueryForIntent(['सुनीता', 'देवी'], 'patient_memory')).toBe('');
  });
});
