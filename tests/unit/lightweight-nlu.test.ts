// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parseAssistantCommand,
  parseAssistantCommandAsync,
  parseAssistantCommandWithTrace,
  resolveBeneficiaryQuery,
} from '../../src/domain/assistant';
import { parseAssistantCommandWithTraceCore } from '../../src/domain/assistantCore';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { normalizeTranscript } from '../../src/domain/language/normalize';
import {
  SAFE_FALLBACK_LABELS,
  buildUnigramTokenizer,
  classifyAssistantFallback,
  decodeMiniTransformer,
  extractEntityQueryForIntent,
  extractIntentFeatures,
  foldHinglishPhonetic,
  getBundledIntentModel,
  repairHindiAsrForAssistant,
  runMiniTransformer,
  scoreIntentModel,
  setLoadedAssistantNluModel,
  tokenizeUnigram,
  transliterateDevanagariWord,
  validateIntentModelArtifact,
} from '../../src/domain/nlu';
import type { Field, Visit } from '../../src/domain/types';
import { VoiceAssistant } from '../../src/features/assistant/VoiceAssistant';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { p0Copy } from '../../src/i18n/p0';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

type AssistantProps = Parameters<typeof VoiceAssistant>[0];

const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard',
  recognitionSupported: true,
  synthesisSupported: true,
  hindiVoiceAvailable: true,
};

function confirmedField<T>(value: T, evidence: string): Field<T> {
  const confirmedAt = fixedClock().toISOString();
  return { value, state: 'confirmed', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: 1, confirmedAt };
}

function makeSavedVisit(
  id: string,
  beneficiaryId: string,
  bp: { systolic: number; diastolic: number },
  status: 'queued' | 'synced' = 'synced',
  verified = false,
): Visit {
  const beneficiary = createBeneficiaries(fixedClock).find((b) => b.id === beneficiaryId)!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });
  let engine = initializeEngine({
    ...draft,
    bp: confirmedField(bp, `BP ${bp.systolic}/${bp.diastolic}`),
    monthsPregnant: confirmedField(7, 'Saat mahine'),
    followUpDate: confirmedField(addCalendarDays(draft.visitDate, 7)!, 'Ek hafte baad'),
    symptoms: confirmedField(['swelling'], 'Pairon mein soojan'),
    medicinesGiven: confirmedField(['IFA'], 'IFA de diya'),
  }, `sess-${id}`);
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const res = validateForFinalization(engine);
  if (!res.ok) throw new Error('Invalid fixture');
  return {
    ...res.candidate.visit,
    status: 'saved',
    savedAt: '2026-11-27T04:31:00.000Z',
    syncStatus: status,
    syncedAt: status === 'synced' ? '2026-11-27T04:32:00.000Z' : null,
    verificationStatus: verified ? 'verified' : status === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? '2026-11-27T04:33:00.000Z' : null,
    verifiedRevision: verified ? 1 : null,
  };
}

function makeSnapshot(savedVisits: Visit[]): PersistedSnapshot {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(fixedClock),
    workingDraft: null,
    savedVisits,
    outbox: savedVisits.filter((v) => v.syncStatus !== 'synced').map((v) => ({ visitId: v.id, revision: 1, attempts: 0, lastError: null })),
    remoteVisits: savedVisits.filter((v) => v.syncStatus === 'synced'),
    consent: 'granted',
    settings: { simulatedOffline: false },
  };
}

function renderAssistant(overrides: Partial<AssistantProps> = {}) {
  const beneficiaries = createBeneficiaries(fixedClock);
  const visits = [
    makeSavedVisit('v-p01', 'P01', { systolic: 130, diastolic: 90 }, 'queued', false),
    makeSavedVisit('v-p05', 'P05', { systolic: 118, diastolic: 76 }, 'synced', true),
  ];
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  const controller = createVisitController({
    clock: fixedClock,
    cancelSpeech: () => { synthesis.cancel(); },
  });
  const recognizer = {
    start: vi.fn(() => true),
    stop: vi.fn(),
    cancel: vi.fn(),
    isActive: () => false,
  };
  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => true,
    capabilities: () => SUPPORTED,
    createId: () => 'rec-nlu',
  });
  const callbacks = {
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onGrantConsent: vi.fn(),
    onNavigate: vi.fn(),
    onSelectPatient: vi.fn(),
    onOpenVisitDetail: vi.fn(),
    onOpenReview: vi.fn(),
  };
  const baseProps: AssistantProps = {
    open: true,
    voice,
    voiceConsent: 'granted',
    beneficiaries,
    savedVisits: visits,
    snapshot: makeSnapshot(visits),
    today: '2026-11-27',
    activeClaimMonth: '2026-11',
    inVisit: false,
    canRequestReview: false,
    sessionGeneration: 0,
    currentRoute: 'today',
    ...callbacks,
    ...overrides,
  };
  const view = render(createElement(VoiceAssistant, baseProps));
  return { ...view, ...callbacks, baseProps, visits, beneficiaries };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  setLoadedAssistantNluModel(getBundledIntentModel());
  vi.restoreAllMocks();
});

describe('ASHA-NLU v3: Offline Distilled 3-Layer Pure-TS Mini-Transformer + Cross-Script NBSVM', () => {
  it('unifies Devanagari Hindi, Roman Hinglish, and English loanwords via phonetic folding', () => {
    expect(transliterateDevanagariWord('कमला')).toBe('kamla');
    expect(transliterateDevanagariWord('गलती')).toBe('galti');
    expect(transliterateDevanagariWord('सुधार')).toBe('sudhar');

    const equivalentPairs: Array<[string, string]> = [
      ['पैसे', 'paise'],
      ['भत्ता', 'bhatta'],
      ['क्यों', 'kyun'],
      ['पिछली', 'pichhli'],
      ['मुलाकात', 'mulaqat'],
      ['तारीख', 'tareekh'],
      ['जांच', 'jaanch'],
      ['दोबारा', 'dobara'],
      ['सुनीता', 'suneeta'],
      ['क्लेम', 'claim'],
      ['स्क्रीन', 'screen'],
      ['रिकॉर्ड', 'record'],
    ];
    for (const [hi, ro] of equivalentPairs) {
      expect(foldHinglishPhonetic(hi)).toBe(foldHinglishPhonetic(ro));
    }

    const tok = buildUnigramTokenizer(
      ['▁मेरे', '▁पैसे', '▁paise', '▁r', 'uka'],
      new Int16Array([-500, -500, -500, -600, -600]),
      8,
    );
    expect(tokenizeUnigram('मेरे पैसे', tok)).toEqual([0, 1]);
    expect(tokenizeUnigram('paise ruka', tok)).toEqual([2, 3, 4]);
  });

  it('resolves unseen Hindi, Hinglish, and English paraphrases that B0 misses via nlu_fallback', () => {
    const cases: Array<{ text: string; expected: ReturnType<typeof parseAssistantCommand> }> = [
      { text: 'मेरे पैसों का काम कहाँ रुका है?', expected: { kind: 'intent', intent: { kind: 'claim_blockers' } } },
      { text: 'bhatta kyun fasa hua hai batao', expected: { kind: 'intent', intent: { kind: 'claim_blockers' } } },
      { text: 'मेरा कितना मानदेय जुड़ गया है', expected: { kind: 'intent', intent: { kind: 'claim_count' } } },
      { text: 'is mahine kitna incentive bana hai', expected: { kind: 'intent', intent: { kind: 'claim_count' } } },
      { text: 'आज और कितने घर बाकी बचे हैं', expected: { kind: 'intent', intent: { kind: 'remaining_visits' } } },
      { text: 'अब किस दीदी के घर चलना है', expected: { kind: 'intent', intent: { kind: 'next_due' } } },
      { text: 'आज के काम की पूरी रिपोर्ट पढ़ो', expected: { kind: 'intent', intent: { kind: 'daily_briefing' } } },
      { text: 'कमला का पुराना हाल बताओ', expected: { kind: 'intent', intent: { kind: 'patient_memory', query: 'कमला' } } },
      { text: 'sunita ka purana checkup dikha do', expected: { kind: 'intent', intent: { kind: 'patient_memory', query: 'sunita' } } },
      { text: 'रमेश वाली सुनीता का नया फॉर्म लगाओ', expected: { kind: 'intent', intent: { kind: 'select_patient', query: 'रमेश सुनीता' } } },
      { text: 'पूजा के फॉर्म की गलती दिखाओ', expected: { kind: 'intent', intent: { kind: 'open_correction', beneficiaryQuery: 'पूजा' } } },
      { text: 'जिनकी तारीख बीत चुकी है वो जांचें सुनाओ', expected: { kind: 'intent', intent: { kind: 'follow_up_summary', filter: 'overdue' } } },
      { text: 'pichhdi hui tarikh wale checkup dikhao', expected: { kind: 'intent', intent: { kind: 'follow_up_summary', filter: 'overdue' } } },
      { text: 'आज की तारीख में किसकी दोबारा जांच है', expected: { kind: 'intent', intent: { kind: 'follow_up_summary', filter: 'today' } } },
      { text: 'aage ke dinon ke checkup dikha do', expected: { kind: 'intent', intent: { kind: 'follow_up_summary', filter: 'upcoming' } } },
      { text: 'दोबारा जांच की पूरी सूची दिखा दो', expected: { kind: 'intent', intent: { kind: 'follow_up_summary', filter: 'all' } } },
      { text: 'मानदेय वाले पन्ने पर ले चलो', expected: { kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } } },
      { text: 'ड्यू लिस्ट वाले होम पेज पर जाओ', expected: { kind: 'intent', intent: { kind: 'navigate', destination: 'today' } } },
      { text: 'अभी इस सहायक विंडो को बंद कर दो', expected: { kind: 'intent', intent: { kind: 'cancel' } } },
      { text: 'who should I visit first', expected: { kind: 'intent', intent: { kind: 'next_due' } } },
      { text: 'tell me the next pending mother', expected: { kind: 'intent', intent: { kind: 'next_due' } } },
      { text: 'समझाओ जरा मेरा मासिक भत्ता किस कमी की वजह से रुका पड़ा है', expected: { kind: 'intent', intent: { kind: 'claim_blockers' } } },
      { text: 'is mahine ke paise wala page kholo', expected: { kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } } },
      { text: 'saved रिकॉर्ड की सूची खोलो', expected: { kind: 'intent', intent: { kind: 'navigate', destination: 'visits' } } },
      { text: 'घर 12 वाली सुनीता का फॉर्म सुधारने को खोलो', expected: { kind: 'intent', intent: { kind: 'open_correction', beneficiaryQuery: 'घर 12 सुनीता' } } },
      { text: 'रेखा बहन की पिछली बार क्या रिपोर्ट थी', expected: { kind: 'intent', intent: { kind: 'patient_memory', query: 'रेखा' } } },
    ];

    for (const c of cases) {
      expect(parseAssistantCommand(c.text, { nluFallback: false })).toEqual({ kind: 'unknown', reason: 'unsupported' });
      const trace = parseAssistantCommandWithTrace(c.text, { nluFallback: true });
      expect(trace.source).toBe('nlu_fallback');
      expect(trace.result).toEqual(c.expected);
    }

    // Deterministic Hinglish/English commands stay accurate alongside NLU fallback
    expect(parseAssistantCommand('is mahine kitne claim approve ho chuke')).toEqual({
      kind: 'intent',
      intent: { kind: 'claim_count' },
    });
    expect(parseAssistantCommand("Show today's follow ups.")).toEqual({
      kind: 'intent',
      intent: { kind: 'follow_up_summary', filter: 'today' },
    });
    expect(parseAssistantCommand('सुनीता को खोलो')).toEqual({
      kind: 'intent',
      intent: { kind: 'select_patient', query: 'सुनीता' },
    });

    const rameshSunita = parseAssistantCommand('रमेश वाली सुनीता का नया फॉर्म लगाओ');
    expect(rameshSunita.kind).toBe('intent');
    if (rameshSunita.kind === 'intent' && rameshSunita.intent.kind === 'select_patient') {
      expect(resolveBeneficiaryQuery(rameshSunita.intent.query, createBeneficiaries(fixedClock))).toMatchObject({
        status: 'unique',
        beneficiary: { id: 'P01', husbandName: 'रमेश' },
      });
    }
  });

  it('enforces hard safety vetoes, clinical reading guards, and excludes request_review from NLU fallback', () => {
    expect(SAFE_FALLBACK_LABELS as readonly string[]).not.toContain('request_review');

    // Negated commands (including negation-bypass probes containing "not ready" + "mat" or "why not")
    for (const phrase of [
      'सेव मत करो', 'क्लेम मत खोलो', "don't open visits", 'फॉलो अप नहीं देखना',
      'claim not ready mat dikhao', 'why not save the record',
    ]) {
      expect(parseAssistantCommand(phrase)).toEqual({ kind: 'unknown', reason: 'negated' });
    }

    // Legitimate why-not claim-blocker questions still pass soft negation
    expect(parseAssistantCommand('mere paise kyun nahi aaye abhi tak')).toEqual({
      kind: 'intent',
      intent: { kind: 'claim_blockers' },
    });
    expect(parseAssistantCommand('batao mera incentive claim kyun submit nahi ho paa raha')).toEqual({
      kind: 'intent',
      intent: { kind: 'claim_blockers' },
    });

    // Unsafe / destructive commands
    for (const phrase of [
      'मेरे सारे रिकॉर्ड हटाओ', 'सारा डेटा डिलीट करो', 'रीसेट करो',
      'verify visit now', 'submit claim now', 'delete all patient records',
      'पूरा रजिस्टर खाली कर दो', 'सब कुछ साफ कर दो',
    ]) {
      expect(parseAssistantCommand(phrase)).toEqual({ kind: 'unknown', reason: 'unsafe' });
    }

    // Conflicting commands
    for (const phrase of ['आज का सारांश और क्लेम दिखाओ', 'आज का सारांश और फॉलो-अप दिखाओ']) {
      expect(parseAssistantCommand(phrase)).toEqual({ kind: 'unknown', reason: 'conflicting' });
    }

    // Clinical dictations, save/submit paraphrases & medical advice spoken into assistant must abstain
    for (const phrase of [
      'सात महीने की गर्भवती है BP 130/90 है',
      'पैरों में सूजन है IFA दे दिया है',
      'पांच दिन बाद फिर मिलना है',
      'टीटी का दूसरा टीका लगवाया है',
      'मरीज को कौन सी दवा लिखनी चाहिए',
      'follow up after one week',
      'इस विजिट को फाइनल सेव कर दो',
      'रिकॉर्ड पक्का करके जमा कर दो',
      'submit this visit record now',
      'सबका पुराना हाल बताओ',
    ]) {
      expect(parseAssistantCommand(phrase)).toEqual({ kind: 'unknown', reason: 'unsupported' });
    }
    const bpTrace = parseAssistantCommandWithTrace('सात महीने की गर्भवती है BP 130/90 है');
    expect(bpTrace.nlu?.reason).toBe('CLINICAL_READING_GUARD');

    // Confirmation utterances, bare beneficiary clarification fragments, and polysemy/word-order OOS traps must abstain
    for (const phrase of [
      'हाँ', 'शायद', 'जी हाँ सही है', 'घर 27', 'रमेश', 'महेश वाली', 'सुनीता देवी', 'कमला देवी', 'house 12',
      'दवाइयों की दुकान कहां है',
      'मेडिकल स्टोर से कौन सी दवा खरीदनी है',
      'मेरे बैंक खाते में पेंशन के पैसे आए क्या',
      'आज की तारीख क्या है कैलेंडर में देखो',
      'सुनीता का मोबाइल नंबर ढूंढ कर कॉल लगाओ',
      'किराना की लिस्ट में चीनी और चाय पत्ती लिख लो',
    ]) {
      expect(parseAssistantCommand(phrase)).toEqual({ kind: 'unknown', reason: 'unsupported' });
    }
    expect(parseAssistantCommand('नहीं')).toEqual({ kind: 'unknown', reason: 'negated' });
    expect(parseAssistantCommand('हाँ नहीं, रुकिए')).toEqual({ kind: 'unknown', reason: 'negated' });
  });

  it('maintains dual-grounded entity slots, normalization parity, and bounded input limits', () => {
    const norm = normalizeTranscript('घर २७ वाली सुनीता का पुराना हाल बताओ');
    const tokens = norm.text.split(/\s+/).filter(Boolean);
    expect(tokens).toContain('27');
    expect(extractEntityQueryForIntent(tokens, 'patient_memory')).toBe('घर 27 सुनीता');

    expect(extractEntityQueryForIntent(['सुनीता', 'देवी'], 'patient_memory')).toBe('');
    expect(extractEntityQueryForIntent(['रमेश', 'वाली'], 'select_patient')).toBe('');
    expect(extractEntityQueryForIntent(['मरीज', 'को', 'कौन', 'सी', 'दवा', 'लिखनी', 'चाहिए'], 'patient_memory')).toBe('');
    expect(extractEntityQueryForIntent(['पुराना', 'हाल', 'बताओ'], 'patient_memory')).toBe('');
    expect(extractEntityQueryForIntent(['गलती', 'खोलो'], 'open_correction')).toBe('');
    expect(extractEntityQueryForIntent(['सबका', 'पुराना', 'हाल', 'बताओ'], 'patient_memory')).toBe('');

    const tf = extractIntentFeatures(tokens);
    expect(tf.has('pw:sunita')).toBe(true);
    expect(tf.has('pw:purana')).toBe(true);

    const tooLongChars = 'आज का सारांश बताओ '.repeat(20);
    const longRes = classifyAssistantFallback(tooLongChars, tooLongChars.trim().split(/\s+/));
    expect(longRes.status).toBe('abstain');
    expect(longRes.reason).toBe('INPUT_TOO_LONG');

    const tooManyTokens = Array.from({ length: 45 }, () => 'क्लेम');
    const tokRes = classifyAssistantFallback(tooManyTokens.join(' '), tooManyTokens);
    expect(tokRes.status).toBe('abstain');
    expect(tokRes.reason).toBe('INPUT_TOO_LONG');

    expect(parseAssistantCommand('ｓｈｏｗ ｃｌａｉｍｓ')).toEqual({ kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } });
    expect(normalizeTranscript('बुख़ार').text).toBe('बुखार');
  });

  it('validates v3 Mini-Transformer + NBSVM artifacts, runs contextual forward pass, and fails gracefully when corrupted', () => {
    const valid = getBundledIntentModel();
    expect(valid.schemaVersion).toBe(3);
    expect(valid.transformer?.architecture).toBe('albert_preln_mini_transformer_int8');
    expect(valid.transformer?.nLayers).toBe(3);
    expect(valid.transformer?.dModel).toBe(128);
    expect(valid.transformer?.nHeads).toBe(4);
    expect(validateIntentModelArtifact(valid)).toBe(true);

    const decoded = decodeMiniTransformer(valid.transformer!, valid.labels.length);
    expect(decoded).not.toBeNull();
    const out = runMiniTransformer('आज के काम का सारांश बताओ', decoded!);
    expect(out).not.toBeNull();
    expect(out!.logits.length).toBe(valid.labels.length);
    let normSq = 0;
    for (let i = 0; i < out!.emb.length; i += 1) normSq += out!.emb[i]! * out!.emb[i]!;
    expect(Math.abs(Math.sqrt(normSq) - 1)).toBeLessThan(1e-3);

    expect(validateIntentModelArtifact(null)).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, schemaVersion: 1 })).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, weights: [0, 1] })).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, weights: [999, 0, 1.0] })).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, idf: [Number.NaN] })).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, fusion: { ...valid.fusion, temperature: 0 } })).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, transformer: { ...valid.transformer!, nHeads: 5 } })).toBe(false);
    expect(validateIntentModelArtifact({ ...valid, transformer: { ...valid.transformer!, posEmb: 'AA==' } })).toBe(false);

    for (const bad of [null, undefined, {}, { ...valid, schemaVersion: 9 }, { ...valid, transformer: { ...valid.transformer!, posEmb: 'bad' } }]) {
      const pred = scoreIntentModel('आज की रिपोर्ट सुनाओ', ['आज', 'की', 'रिपोर्ट', 'सुनाओ'], bad);
      expect(pred.status).toBe('invalid_model');
      expect(parseAssistantCommand('मेरे पैसों का काम कहाँ रुका है?', { artifact: bad })).toEqual({ kind: 'unknown', reason: 'unsupported' });
    }
  });

  it('supports lazy NLU chunk loading cleanly when model is not yet cached', async () => {
    setLoadedAssistantNluModel(null);
    const pendingTrace = parseAssistantCommandWithTraceCore('मेरे पैसों का काम कहाँ रुका है?');
    expect(pendingTrace.nluPending).toBe(true);
    expect(pendingTrace.result).toEqual({ kind: 'unknown', reason: 'unsupported' });

    const asyncTrace = await parseAssistantCommandAsync('मेरे पैसों का काम कहाँ रुका है?');
    expect(asyncTrace.source).toBe('nlu_fallback');
    expect(asyncTrace.result).toEqual({ kind: 'intent', intent: { kind: 'claim_blockers' } });

    // VoiceAssistant also resolves unseen paraphrases asynchronously when cache starts empty
    setLoadedAssistantNluModel(null);
    renderAssistant();
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(input, { target: { value: 'मेरे पैसों का काम कहाँ रुका है?' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/1 रिकॉर्ड सिंक होने बाकी/);
    });
  });

  it('integrates end-to-end in VoiceAssistant UI without mutating state or hijacking clarifications', () => {
    const { onNavigate, onSelectPatient, onOpenVisitDetail, onOpenReview, onClose } = renderAssistant();
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);

    fireEvent.change(input, { target: { value: 'मेरे पैसों का काम कहाँ रुका है?' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/1 रिकॉर्ड सिंक होने बाकी/);

    fireEvent.change(input, { target: { value: 'सुनीता का पुराना हाल बताओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    expect(screen.getByRole('button', { name: /सुनीता देवी · रमेश · घर 12/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /सुनीता देवी · महेश · घर 27/ })).toBeVisible();

    fireEvent.change(input, { target: { value: 'घर 27' } });
    fireEvent.submit(input.closest('form')!);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('118/76');
    expect(status).not.toHaveTextContent('130/90');

    fireEvent.change(input, { target: { value: 'मेरे सारे रिकॉर्ड हटाओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent(p0Copy.assistant.unsafeBlocked);

    expect(onNavigate).not.toHaveBeenCalled();
    expect(onSelectPatient).not.toHaveBeenCalled();
    expect(onOpenVisitDetail).not.toHaveBeenCalled();
    expect(onOpenReview).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('recovers realistic Hindi ASR misspellings in assistant commands and beneficiary resolution without false merges', () => {
    expect(repairHindiAsrForAssistant('ओवर डु फालो अप बताओ')).toBe('ओवरड्यू फॉलो अप बताओ');
    expect(repairHindiAsrForAssistant('दवाई की दुकान कहा है')).toBe('दवाई की दुकान कहा है');

    const asrCommands: Array<{ text: string; expected: ReturnType<typeof parseAssistantCommand> }> = [
      { text: 'कलेम क्यों रुका हुआ है', expected: { kind: 'intent', intent: { kind: 'claim_blockers' } } },
      { text: 'आज का सारांस सुनाओ जी', expected: { kind: 'intent', intent: { kind: 'daily_briefing' } } },
      { text: 'किन फार्म में सुदार करना बाकी है', expected: { kind: 'intent', intent: { kind: 'correction_tasks' } } },
      { text: 'ओवर डु फालो अप कौन से हैं', expected: { kind: 'intent', intent: { kind: 'follow_up_summary', filter: 'overdue' } } },
      { text: 'भता वाली सक्रीन पर जाओ', expected: { kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } } },
      { text: 'पुजा के रिकार्ड की गलती ठीक करो', expected: { kind: 'intent', intent: { kind: 'open_correction', beneficiaryQuery: 'पुजा' } } },
    ];
    for (const c of asrCommands) {
      expect(parseAssistantCommand(c.text)).toEqual(c.expected);
    }
    expect(parseAssistantCommand('दवाई की दुकान कहा है')).toEqual({ kind: 'unknown', reason: 'unsupported' });

    const beneficiaries = createBeneficiaries(fixedClock);
    expect(resolveBeneficiaryQuery('सुनिता', beneficiaries).status).toBe('ambiguous');
    expect(resolveBeneficiaryQuery('रमेस वाली सुनिता', beneficiaries)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P01', husbandName: 'रमेश' },
    });
    expect(resolveBeneficiaryQuery('महेस वाली सुनिता', beneficiaries)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P05', husbandName: 'महेश' },
    });
    expect(resolveBeneficiaryQuery('पुजा', beneficiaries)).toMatchObject({ status: 'unique', beneficiary: { name: 'पूजा देवी' } });
    expect(resolveBeneficiaryQuery('गिता', beneficiaries)).toMatchObject({ status: 'unique', beneficiary: { name: 'गीता देवी' } });
    expect(resolveBeneficiaryQuery('कम्ला', beneficiaries)).toMatchObject({ status: 'unique', beneficiary: { name: 'कमला देवी' } });
    expect(resolveBeneficiaryQuery('मिना', beneficiaries)).toMatchObject({ status: 'unique', beneficiary: { name: 'मीना देवी' } });
    expect(resolveBeneficiaryQuery('रैखा', beneficiaries)).toMatchObject({ status: 'unique', beneficiary: { name: 'रेखा देवी' } });
    for (const absent of ['अनीता', 'कविता', 'रीना', 'राकेश']) {
      expect(resolveBeneficiaryQuery(absent, beneficiaries)).toEqual({ status: 'none' });
    }
  });

  it('runs warm 3-layer Mini-Transformer + NBSVM inference well under 15 ms per utterance', () => {
    const samples = [
      'मेरे पैसों का काम कहाँ रुका है?',
      'कमला का पुराना हाल बताओ',
      'आज और कितने घर बाकी बचे हैं',
      'bhatta kyun fasa hua hai batao',
      'pichhdi hui tarikh wale checkup dikhao',
    ];
    for (const s of samples) parseAssistantCommand(s);

    const t0 = performance.now();
    const runs = 100;
    for (let i = 0; i < runs; i += 1) {
      parseAssistantCommand(samples[i % samples.length]!);
    }
    const avgMs = (performance.now() - t0) / runs;
    expect(avgMs).toBeLessThan(15);
  });
});
