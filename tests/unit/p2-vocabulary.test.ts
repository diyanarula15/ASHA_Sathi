import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAssistantCommand, resolveBeneficiaryQuery } from '../../src/domain/assistant';
import { selectClaimReadiness } from '../../src/domain/claims';
import {
  acknowledgeFinalReview, beginConfirmation, beginTargetedParseRequest, initializeEngine,
  respondToConfirmation, tryApplyTargetedParseResult, validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER, type ParseContext } from '../../src/domain/engineContracts';
import { selectFollowUpTasks } from '../../src/domain/followUpPlanner';
import { normalizeText } from '../../src/domain/language/normalize';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import { evaluateFinalReview, evaluateProvisionalReview } from '../../src/domain/rules';
import type { Visit, VocabularyEntry, VocabularySnapshot, VocabularyTarget } from '../../src/domain/types';
import {
  APPROVED_MEDICAL_HINT_TERMS, MAX_RECOGNITION_HINTS, MAX_VOCABULARY_ENTRIES_PER_SCOPE,
  selectActiveVocabulary, selectRecognitionHints, validateVocabularyEntry, vocabularyScopeFor,
} from '../../src/domain/vocabulary';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import { applyMedicalPhrases, MEDICAL_PHRASES_BY_CONTEXT } from '../../src/services/speech/context';
import type {
  LiveRecognizer, RecordingSnapshot, SpeechSynthesisProvider,
} from '../../src/services/speech/contracts';
import {
  createBrowserRecognizer, type BrowserRecognitionErrorEventLike, type BrowserRecognitionEventLike,
  type BrowserRecognitionLike,
} from '../../src/services/speech/recognition';

const beneficiaries = createBeneficiaries(fixedClock);
const ben = (id: string) => beneficiaries.find((b) => b.id === id)!;
const baseDraft = createWorkingDraft(ben('P01'), { clock: fixedClock, createId: () => 'p2-draft-1' });
const NOW = '2026-11-28T05:00:00.000Z';

const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true,
};

function makeEntry(
  id: string,
  alias: string,
  target: VocabularyTarget,
  enabled = true,
): VocabularyEntry {
  return {
    id,
    alias,
    normalizedAlias: normalizeText(alias),
    target,
    enabled,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeVocab(entries: VocabularyEntry[], version = 1, scopeId = 'asha-1'): VocabularySnapshot {
  return Object.freeze({
    version,
    scopeId,
    entries: Object.freeze(entries),
  });
}

function parseWith(text: string, vocabulary?: VocabularySnapshot, visitDate = baseDraft.visitDate) {
  const ctx: ParseContext = {
    draft: { ...baseDraft, visitDate },
    source: 'browser',
    ...(vocabulary ? { vocabulary } : {}),
  };
  return parseVisit(text, ctx);
}

const statusMap = (field: ReturnType<typeof parseWith>['fields']['symptoms']): Record<string, string> =>
  Object.fromEntries((field.findings ?? []).map(({ concept, status }) => [concept, status]));

function makeFakeRecognizer() {
  let active = false;
  const startedCalls: Array<Parameters<LiveRecognizer['start']>[0]> = [];
  const startedStreamCalls: Array<Parameters<NonNullable<LiveRecognizer['startWithStream']>>[0]> = [];
  let deliver: ((snap: RecordingSnapshot) => void) | null = null;
  const recognizer: LiveRecognizer & {
    startedCalls: typeof startedCalls;
    startedStreamCalls: typeof startedStreamCalls;
    emit: (partial: Partial<RecordingSnapshot> & { status: RecordingSnapshot['status'] }) => void;
  } = {
    startedCalls,
    startedStreamCalls,
    start: vi.fn<LiveRecognizer['start']>((options, onUpdate) => {
      if (active) return false;
      active = true;
      startedCalls.push(options);
      deliver = onUpdate;
      return true;
    }),
    startWithStream: vi.fn<NonNullable<LiveRecognizer['startWithStream']>>((options, onUpdate, stream) => {
      stream.getTracks().forEach((t) => t.stop());
      if (active) return false;
      active = true;
      startedStreamCalls.push(options);
      deliver = onUpdate;
      return true;
    }),
    stop: vi.fn(() => { active = false; }),
    cancel: vi.fn(() => { active = false; deliver = null; }),
    isActive: () => active,
    emit(partial) {
      if (!deliver) throw new Error('No active recognizer callback');
      if (['completed', 'error', 'cancelled'].includes(partial.status)) active = false;
      deliver({
        recordingId: 'rec-1', finalText: '', interimText: '', soundDetected: true,
        elapsedMs: 100, runCount: 1, endReason: null, error: null, ...partial,
      });
    },
  };
  return recognizer;
}

function makeSynthesis(): SpeechSynthesisProvider {
  return { getVoices: () => [], speak: vi.fn(async () => undefined), cancel: vi.fn() };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('P2 Personalized Vocabulary: parser integration (PV-T01, PV-T03..PV-T05)', () => {
  it('PV-T01: matches custom symptom and medicine aliases with exact UTF-16 evidence spans without altering numbers, BP, or dates', () => {
    const vocab = makeVocab([
      makeEntry('v1', 'पांव भारी', { kind: 'symptom', code: 'swelling' }),
      makeEntry('v2', 'माथा भारी', { kind: 'symptom', code: 'headache' }),
      makeEntry('v3', 'Taqat Ki Goli', { kind: 'medicine', code: 'IFA' }),
      makeEntry('v4', 'टीटी सुई', { kind: 'medicine', code: 'TT' }),
    ]);

    const transcript = 'सात महीने, बीपी 130/90, पांव भारी है, माथा भारी है, Taqat Ki Goli दे दी, टीटी सुई लगाया, एक हफ्ते बाद फॉलो अप।';
    const result = parseWith(transcript, vocab, '2026-11-27');

    expect(result.transcript).toBe(transcript);
    expect(result.fields.bp).toMatchObject({ value: { systolic: 130, diastolic: 90 }, state: 'needs_confirmation' });
    expect(result.fields.monthsPregnant).toMatchObject({ value: 7, state: 'needs_confirmation' });
    expect(result.fields.followUpDate).toMatchObject({ value: '2026-12-04', state: 'needs_confirmation' });

    expect(result.fields.symptoms).toMatchObject({
      value: ['swelling', 'headache'],
      state: 'needs_confirmation',
    });
    expect(result.fields.symptoms.findings).toEqual([
      { concept: 'swelling', status: 'present', context: 'reported', evidence: ['पांव भारी है'] },
      { concept: 'headache', status: 'present', context: 'reported', evidence: ['माथा भारी है'] },
    ]);

    expect(result.fields.medicinesGiven).toMatchObject({
      value: ['IFA', 'TT'],
      state: 'needs_confirmation',
    });
    expect(result.fields.medicinesGiven.findings).toEqual([
      { concept: 'IFA', status: 'present', context: 'reported', evidence: ['Taqat Ki Goli दे दी'] },
      { concept: 'TT', status: 'present', context: 'reported', evidence: ['टीटी सुई लगाया'] },
    ]);

    for (const span of result.evidenceSpans) {
      expect(transcript.slice(span.start, span.end)).toBe(span.text);
    }
    expect(result.notes).toBe('');
  });

  it('PV-T03: applies negation, plan, uncertainty, history, conditional, instruction, and discussion semantics identically to custom aliases while keeping generic दवा दे दी unknown', () => {
    const vocab = makeVocab([
      makeEntry('v1', 'ताकत की गोली', { kind: 'medicine', code: 'IFA' }),
      makeEntry('v2', 'टिटनेस सुई', { kind: 'medicine', code: 'TT' }),
      makeEntry('v3', 'माथा भारी', { kind: 'symptom', code: 'headache' }),
      makeEntry('v4', 'पांव भारी', { kind: 'symptom', code: 'swelling' }),
    ]);

    // Generic medicine mention without explicit medicine or alias stays unknown
    const generic = parseWith('दवा दे दी', vocab);
    expect(generic.fields.medicinesGiven).toMatchObject({ value: null, state: 'missing' });
    expect(generic.notes).toBe('दवा दे दी');

    // Medicine: present, absent, uncertain, planned, discussion
    expect(parseWith('ताकत की गोली दिया', vocab).fields.medicinesGiven).toMatchObject({
      value: ['IFA'],
      state: 'needs_confirmation',
      findings: [{ concept: 'IFA', status: 'present', context: 'reported', evidence: ['ताकत की गोली दिया'] }],
    });
    expect(parseWith('ताकत की गोली नहीं दिया', vocab).fields.medicinesGiven).toMatchObject({
      value: [],
      state: 'needs_confirmation',
      findings: [{ concept: 'IFA', status: 'absent', context: 'negated', evidence: ['ताकत की गोली नहीं दिया'] }],
    });
    expect(parseWith('ताकत की गोली शायद दी', vocab).fields.medicinesGiven).toMatchObject({
      value: null,
      state: 'ambiguous',
      findings: [{ concept: 'IFA', status: 'ambiguous', context: 'uncertain', evidence: ['ताकत की गोली शायद दी'] }],
    });
    expect(parseWith('ताकत की गोली दिया या नहीं', vocab).fields.medicinesGiven).toMatchObject({
      value: null,
      state: 'ambiguous',
      findings: [{ concept: 'IFA', status: 'ambiguous', context: 'question', evidence: ['ताकत की गोली दिया या नहीं'] }],
    });
    const planned = parseWith('ताकत की गोली कल देना है', vocab);
    expect(planned.fields.medicinesGiven).toMatchObject({ value: null, state: 'missing' });
    expect(statusMap(planned.fields.medicinesGiven)).toEqual({ IFA: 'not_reported' });
    expect(planned.notes).toBe('ताकत की गोली कल देना है');

    // Symptom: negated, historical, instruction, conditional, discussion
    expect(statusMap(parseWith('माथा भारी नहीं है', vocab).fields.symptoms)).toEqual({ headache: 'absent' });
    expect(parseWith('माथा भारी पहले था', vocab).fields.symptoms).toMatchObject({
      value: null,
      state: 'ambiguous',
      findings: [{ concept: 'headache', status: 'ambiguous', context: 'historical', evidence: ['माथा भारी पहले था'] }],
    });
    expect(statusMap(parseWith('माथा भारी होने पर बताना', vocab).fields.symptoms)).toEqual({ headache: 'not_reported' });
    expect(statusMap(parseWith('अगर पांव भारी हो तो बताना', vocab).fields.symptoms)).toEqual({ swelling: 'not_reported' });
    expect(statusMap(parseWith('पांव भारी के बारे में बात की', vocab).fields.symptoms)).toEqual({ swelling: 'not_reported' });
  });

  it('PV-T04: isolates custom symptom and medicine clauses, preserves general absence rules, and ignores disabled entries', () => {
    const vocab = makeVocab([
      makeEntry('v1', 'माथा भारी', { kind: 'symptom', code: 'headache' }, true),
      makeEntry('v2', 'ताकत की गोली', { kind: 'medicine', code: 'IFA' }, true),
      makeEntry('v3', 'तप आना', { kind: 'symptom', code: 'fever' }, false),
    ]);

    const mixed = parseWith('माथा भारी है, ताकत की गोली नहीं दी, तप आना है', vocab);
    expect(mixed.fields.symptoms).toMatchObject({
      value: ['headache'],
      state: 'needs_confirmation',
    });
    expect(statusMap(mixed.fields.symptoms)).toEqual({ headache: 'present' });
    expect(mixed.fields.medicinesGiven).toMatchObject({
      value: [],
      state: 'needs_confirmation',
    });
    expect(statusMap(mixed.fields.medicinesGiven)).toEqual({ IFA: 'absent' });
    expect(mixed.notes).toContain('तप आना है');

    // General absence strings still behave identically
    expect(parseWith('कोई लक्षण नहीं', vocab).fields.symptoms).toMatchObject({
      value: [],
      state: 'needs_confirmation',
    });
    expect(parseWith('कोई दवा नहीं दी', vocab).fields.medicinesGiven).toMatchObject({
      value: [],
      state: 'needs_confirmation',
    });
    expect(parseWith('कोई लक्षण नहीं, माथा भारी है', vocab).fields.symptoms).toMatchObject({
      value: null,
      state: 'ambiguous',
    });
  });

  it('PV-T05: avoids substring false positives for custom single-token and multi-token aliases', () => {
    const vocab = makeVocab([
      makeEntry('v1', 'तप', { kind: 'symptom', code: 'fever' }),
      makeEntry('v2', 'para', { kind: 'medicine', code: 'IFA' }),
      makeEntry('v3', 'लाल भारी गोली', { kind: 'medicine', code: 'TT' }),
    ]);

    const unrelated = parseWith('तपस्या अच्छी है, paracetamol दिया, लाल गोली दिया', vocab);
    expect(unrelated.fields.symptoms).toMatchObject({ value: null, state: 'missing' });
    expect(unrelated.fields.medicinesGiven).toMatchObject({ value: null, state: 'missing' });

    const exact = parseWith('तप है, para दे दिया', vocab);
    expect(exact.fields.symptoms).toMatchObject({ value: ['fever'], state: 'needs_confirmation' });
    expect(exact.fields.medicinesGiven).toMatchObject({ value: ['IFA'], state: 'needs_confirmation' });
  });
});

describe('P2 Personalized Vocabulary: validation & immutability of committed records (PV-T06..PV-T09, PV-T18)', () => {
  it('PV-T06: rejects reserved words, numbers, generic clinical terms, built-in collisions, malformed inputs, and scope limit', () => {
    const reservedInputs = [
      'हाँ', 'नहीं', 'शायद', 'शब्द 120', 'सात', 'अ/ब', 'दवा', 'गोली', 'आयरन की गोली', 'दिया',
      'सेव', 'सत्यापित', 'verify', 'reset', 'दे दिया', 'कोई दवा',
    ];
    for (const alias of reservedInputs) {
      expect(validateVocabularyEntry({ alias, target: { kind: 'medicine', code: 'IFA' } }, [], beneficiaries)).toEqual({
        ok: false,
        code: 'RESERVED_OR_NUMERIC',
      });
    }

    const builtIns = ['बुखार', 'सूजन', 'IFA', 'सिर दर्द', 'BP', 'अगली मुलाक़ात'];
    for (const alias of builtIns) {
      expect(validateVocabularyEntry({ alias, target: { kind: 'symptom', code: 'fever' } }, [], beneficiaries)).toEqual({
        ok: false,
        code: 'BUILTIN_COLLISION',
      });
    }

    expect(validateVocabularyEntry({ alias: '   ', target: { kind: 'symptom', code: 'fever' } }, [], beneficiaries)).toEqual({
      ok: false,
      code: 'EMPTY_ALIAS',
    });
    expect(validateVocabularyEntry({ alias: 'अ'.repeat(65), target: { kind: 'symptom', code: 'fever' } }, [], beneficiaries)).toEqual({
      ok: false,
      code: 'ALIAS_TOO_LONG',
    });
    for (const malformed of ['---', '/', '120']) {
      expect(validateVocabularyEntry({ alias: malformed, target: { kind: 'symptom', code: 'fever' } }, [], beneficiaries)).toEqual({
        ok: false,
        code: 'MALFORMED_ALIAS',
      });
    }
    expect(validateVocabularyEntry({ alias: 'एक दो तीन चार पांच छह सात', target: { kind: 'symptom', code: 'fever' } }, [], beneficiaries)).toEqual({
      ok: false,
      code: 'TOO_MANY_TOKENS',
    });

    const fullEntries = Array.from({ length: MAX_VOCABULARY_ENTRIES_PER_SCOPE }, (_, index) =>
      makeEntry(`e-${index}`, `नया शब्द ${String.fromCharCode(65 + (index % 26))}${String.fromCharCode(65 + Math.floor(index / 26))}`, {
        kind: 'symptom',
        code: 'fever',
      }),
    );
    expect(validateVocabularyEntry(
      { alias: 'माथा चकराना', target: { kind: 'symptom', code: 'swelling' } },
      fullEntries,
      beneficiaries,
    )).toEqual({ ok: false, code: 'LIMIT_REACHED' });
  });

  it('PV-T07: rejects conflicting concepts, overlapping clinical phrases, and invalid targets', () => {
    const existing = [
      makeEntry('v1', 'माथा भारी', { kind: 'symptom', code: 'headache' }),
      makeEntry('v2', 'लाल कैप्सूल', { kind: 'medicine', code: 'IFA' }),
    ];

    expect(validateVocabularyEntry(
      { alias: 'माथा भारी', target: { kind: 'symptom', code: 'fever' } },
      existing,
      beneficiaries,
    )).toMatchObject({ ok: false, code: 'CONFLICTING_MAPPING', existingEntry: existing[0] });

    expect(validateVocabularyEntry(
      { alias: 'माथा भारी', target: { kind: 'beneficiary', beneficiaryId: 'P01' } },
      existing,
      beneficiaries,
    )).toMatchObject({ ok: false, code: 'CONFLICTING_MAPPING', existingEntry: existing[0] });

    expect(validateVocabularyEntry(
      { alias: 'बड़ी लाल कैप्सूल', target: { kind: 'medicine', code: 'TT' } },
      existing,
      beneficiaries,
    )).toMatchObject({ ok: false, code: 'OVERLAPPING_PHRASE', existingEntry: existing[1] });

    expect(validateVocabularyEntry(
      { alias: 'लाल', target: { kind: 'symptom', code: 'bleeding' } },
      existing,
      beneficiaries,
    )).toMatchObject({ ok: false, code: 'OVERLAPPING_PHRASE', existingEntry: existing[1] });

    expect(validateVocabularyEntry(
      { alias: 'नया उपनाम', target: { kind: 'beneficiary', beneficiaryId: 'P999' } },
      existing,
      beneficiaries,
    )).toEqual({ ok: false, code: 'INVALID_TARGET' });

    expect(validateVocabularyEntry(
      { alias: 'कस्टम संकेत', target: { kind: 'hint', term: 'unapproved random term' } },
      existing,
      beneficiaries,
    )).toEqual({ ok: false, code: 'INVALID_TARGET' });
  });

  it('PV-T08: treats duplicate mappings as idempotent even at the scope entry cap', () => {
    const existing = Array.from({ length: MAX_VOCABULARY_ENTRIES_PER_SCOPE }, (_, index) =>
      makeEntry(
        `e-${index}`,
        index === 0 ? 'ताकत कैप्सूल' : `कस्टम पद ${String.fromCharCode(65 + (index % 26))}${String.fromCharCode(65 + Math.floor(index / 26))}`,
        { kind: 'medicine', code: 'IFA' },
      ),
    );

    const dup = validateVocabularyEntry(
      { alias: '  ताकत   कैप्सूल  ', target: { kind: 'medicine', code: 'IFA' } },
      existing,
      beneficiaries,
    );
    expect(dup).toMatchObject({
      ok: true,
      duplicate: true,
      normalizedAlias: 'ताकत कैप्सूल',
      existingEntry: existing[0],
    });
  });

  it('PV-T09 & PV-T18: editing, disabling, or deleting vocabulary entries leaves committed records, flags, claims, and follow-up plans unchanged', () => {
    const initialVocab = makeVocab([
      makeEntry('v1', 'माथा भारी', { kind: 'symptom', code: 'headache' }),
      makeEntry('v2', 'कपारी खून', { kind: 'symptom', code: 'bleeding' }),
      makeEntry('v3', 'ताकत की गोली', { kind: 'medicine', code: 'IFA' }),
    ]);

    const parsed = parseWith(
      'सात महीने, बीपी 150/100, माथा भारी है, कपारी खून है, ताकत की गोली दे दी, एक हफ्ते बाद फॉलो अप।',
      initialVocab,
      '2026-11-27',
    );
    const draft = createWorkingDraft(ben('P01'), { clock: fixedClock, createId: () => 'v-committed-1' });
    let engine = initializeEngine({
      ...draft,
      visitDate: '2026-11-27',
      bp: parsed.fields.bp,
      monthsPregnant: parsed.fields.monthsPregnant,
      followUpDate: parsed.fields.followUpDate,
      symptoms: parsed.fields.symptoms,
      medicinesGiven: parsed.fields.medicinesGiven,
      transcript: parsed.transcript,
      notes: parsed.notes,
    }, 'sess-committed-1');

    for (const field of REQUIRED_FIELD_ORDER) {
      engine = beginConfirmation(engine, field);
      engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, fixedClock).state;
    }
    engine = {
      ...engine,
      visit: {
        ...engine.visit,
        symptoms: { ...engine.visit.symptoms, state: 'confirmed', confirmedVersion: engine.visit.symptoms.version, confirmedAt: fixedClock().toISOString() },
        medicinesGiven: { ...engine.visit.medicinesGiven, state: 'confirmed', confirmedVersion: engine.visit.medicinesGiven.version, confirmedAt: fixedClock().toISOString() },
      },
    };
    engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, fixedClock);
    const finalRes = validateForFinalization(engine);
    expect(finalRes.ok).toBe(true);
    if (!finalRes.ok) throw new Error('Expected valid finalization candidate');
    const finalEval = evaluateFinalReview(finalRes.candidate);
    expect(finalEval.flags.map((f) => f.code)).toEqual(['BP_REVIEW', 'BLEEDING_REVIEW', 'BP_WITH_SYMPTOMS']);

    const savedVisit: Visit = {
      ...finalRes.candidate.visit,
      flags: finalEval.flags,
      ruleVersion: finalEval.ruleVersion,
      status: 'saved',
      savedAt: '2026-11-27T04:35:00.000Z',
      syncStatus: 'synced',
      syncedAt: '2026-11-27T04:36:00.000Z',
      verificationStatus: 'verified',
      verifiedAt: '2026-11-27T04:37:00.000Z',
      verifiedRevision: 1,
    };

    const reviewBefore = evaluateProvisionalReview(savedVisit);
    const claimsBefore = selectClaimReadiness([savedVisit], '2026-11', []);
    const followUpsBefore = selectFollowUpTasks([savedVisit], [], [], '2026-11-27');

    // Now edit, disable, and delete the vocabulary scope
    const editedSnapshot: PersistedSnapshot = {
      schemaVersion: 1,
      beneficiaries,
      workingDraft: null,
      savedVisits: [savedVisit],
      outbox: [],
      remoteVisits: [savedVisit],
      consent: 'granted',
      settings: { simulatedOffline: false },
      vocabulary: {
        version: 2,
        scopes: {
          'asha-1': [makeEntry('v1', 'बदला शब्द', { kind: 'symptom', code: 'fever' }, false)],
        },
      },
    };
    expect(selectActiveVocabulary(editedSnapshot, 'asha-1').entries).toHaveLength(1);
    expect(selectActiveVocabulary(editedSnapshot, 'missing-scope').entries).toEqual([]);

    expect(evaluateProvisionalReview(savedVisit)).toEqual(reviewBefore);
    expect(selectClaimReadiness([savedVisit], '2026-11', [])).toEqual(claimsBefore);
    expect(selectFollowUpTasks([savedVisit], [], [], '2026-11-27')).toEqual(followUpsBefore);
    expect(savedVisit.symptoms.findings).toEqual([
      { concept: 'headache', status: 'present', context: 'reported', evidence: ['माथा भारी है'] },
      { concept: 'bleeding', status: 'present', context: 'reported', evidence: ['कपारी खून है'] },
    ]);
    expect(savedVisit.medicinesGiven.findings).toEqual([
      { concept: 'IFA', status: 'present', context: 'reported', evidence: ['ताकत की गोली दे दी'] },
    ]);
  });
});

describe('P2 Personalized Vocabulary: Assistant nicknames & P1 targeted correction (PV-T10..PV-T12)', () => {
  it('PV-T10: handles shared P01/P05 nicknames as ambiguous without auto-selecting, supports follow-up disambiguation, and preserves intent/safety guards', () => {
    const sharedCheck = validateVocabularyEntry(
      { alias: 'बड़ी दीदी', target: { kind: 'beneficiary', beneficiaryId: 'P05' } },
      [makeEntry('n1', 'बड़ी दीदी', { kind: 'beneficiary', beneficiaryId: 'P01' })],
      beneficiaries,
    );
    expect(sharedCheck).toMatchObject({ ok: true, duplicate: false, sharedBeneficiaryCollision: true });

    const vocab = makeVocab([
      makeEntry('n1', 'बड़ी दीदी', { kind: 'beneficiary', beneficiaryId: 'P01' }),
      makeEntry('n2', 'बड़ी दीदी', { kind: 'beneficiary', beneficiaryId: 'P05' }),
      makeEntry('n3', 'छोटी भाभी', { kind: 'beneficiary', beneficiaryId: 'P03' }),
    ]);

    const selectCmd = parseAssistantCommand('बड़ी दीदी की मुलाकात शुरू करो');
    expect(selectCmd).toEqual({ kind: 'intent', intent: { kind: 'select_patient', query: 'बड़ी दीदी' } });

    const sharedMatch = resolveBeneficiaryQuery('बड़ी दीदी', beneficiaries, vocab);
    expect(sharedMatch.status).toBe('ambiguous');
    if (sharedMatch.status === 'ambiguous') {
      expect(sharedMatch.matches.map((b) => b.id)).toEqual(['P01', 'P05']);
      // Follow-up disambiguation narrows to P05 without leaking P01
      expect(resolveBeneficiaryQuery('घर 27', sharedMatch.matches, vocab)).toMatchObject({
        status: 'unique',
        beneficiary: { id: 'P05' },
      });
    }

    // Unique nickname resolves cleanly
    expect(resolveBeneficiaryQuery('छोटी भाभी', beneficiaries, vocab)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P03' },
    });

    // Conflicting canonical + nickname never picks one silently
    expect(resolveBeneficiaryQuery('कमला छोटी भाभी', beneficiaries, vocab)).toMatchObject({
      status: 'ambiguous',
      matches: expect.arrayContaining([
        expect.objectContaining({ id: 'P02' }),
        expect.objectContaining({ id: 'P03' }),
      ]),
    });

    // Same beneficiary via canonical + nickname deduplicates to unique
    expect(resolveBeneficiaryQuery('मोहन वाली छोटी भाभी', beneficiaries, vocab)).toMatchObject({
      status: 'unique',
      beneficiary: { id: 'P03' },
    });

    // Nicknames never alter unsafe or negated intent rejections
    expect(parseAssistantCommand('बड़ी दीदी को सत्यापित करो')).toEqual({ kind: 'unknown', reason: 'unsafe' });
    expect(parseAssistantCommand('बड़ी दीदी का रिकॉर्ड सेव मत करो')).toEqual({ kind: 'unknown', reason: 'negated' });
    expect(parseAssistantCommand('verify छोटी भाभी')).toEqual({ kind: 'unknown', reason: 'unsafe' });
  });

  it('PV-T11: preserves ambiguity for shared nicknames in patient_memory and open_correction and ignores disabled nicknames', () => {
    const vocab = makeVocab([
      makeEntry('n1', 'दीदी', { kind: 'beneficiary', beneficiaryId: 'P01' }, true),
      makeEntry('n2', 'दीदी', { kind: 'beneficiary', beneficiaryId: 'P05' }, true),
      makeEntry('n3', 'पुरानी मौसी', { kind: 'beneficiary', beneficiaryId: 'P04' }, false),
    ]);

    const memoryCmd = parseAssistantCommand('दीदी की पिछली मुलाकात बताओ');
    expect(memoryCmd).toEqual({ kind: 'intent', intent: { kind: 'patient_memory', query: 'दीदी' } });
    if (memoryCmd.kind === 'intent' && memoryCmd.intent.kind === 'patient_memory') {
      const match = resolveBeneficiaryQuery(memoryCmd.intent.query, beneficiaries, vocab);
      expect(match.status).toBe('ambiguous');
      if (match.status === 'ambiguous') {
        expect(match.matches.map((b) => b.id)).toEqual(['P01', 'P05']);
      }
    }

    const corrCmd = parseAssistantCommand('दीदी का रिकॉर्ड ठीक करो');
    expect(corrCmd).toEqual({ kind: 'intent', intent: { kind: 'open_correction', beneficiaryQuery: 'दीदी' } });
    if (corrCmd.kind === 'intent' && corrCmd.intent.kind === 'open_correction') {
      const match = resolveBeneficiaryQuery(corrCmd.intent.beneficiaryQuery, beneficiaries, vocab);
      expect(match.status).toBe('ambiguous');
    }

    expect(resolveBeneficiaryQuery('पुरानी मौसी', beneficiaries, vocab)).toEqual({ status: 'none' });
  });

  it('PV-T12: supports P1 targeted correction parsing and merging using custom aliases', () => {
    const vocab = makeVocab([
      makeEntry('v1', 'माथा भारी', { kind: 'symptom', code: 'headache' }),
      makeEntry('v2', 'ताकत की गोली', { kind: 'medicine', code: 'IFA' }),
    ]);

    const initialDraft = createWorkingDraft(ben('P01'), { clock: fixedClock, createId: () => 'corr-draft-1' });
    const initialParsed = parseWith('सात महीने, बीपी 130/90, सूजन है, एक हफ्ते बाद फॉलो अप।', vocab, '2026-11-27');
    const engine = initializeEngine({
      ...initialDraft,
      visitDate: '2026-11-27',
      bp: initialParsed.fields.bp,
      monthsPregnant: initialParsed.fields.monthsPregnant,
      followUpDate: initialParsed.fields.followUpDate,
      symptoms: initialParsed.fields.symptoms,
    }, 'sess-corr-1');

    // Targeted correction on medicinesGiven with custom alias
    const medBegun = beginTargetedParseRequest(engine, 'medicinesGiven');
    const medResult = parseTargetedField('medicinesGiven', 'ताकत की गोली दे दी', {
      draft: medBegun.state.visit,
      source: 'browser',
      origin: medBegun.origin,
      vocabulary: vocab,
    });
    expect(medResult.candidate).toMatchObject({
      value: ['IFA'],
      state: 'needs_confirmation',
      evidence: ['ताकत की गोली दे दी'],
    });
    const medApplied = tryApplyTargetedParseResult(medBegun.state, medResult);
    expect(medApplied.outcome).toBe('applied');
    expect(medApplied.state.visit.medicinesGiven).toMatchObject({
      value: ['IFA'],
      state: 'needs_confirmation',
    });

    // Targeted correction on symptoms merges custom alias cleanly with existing swelling finding
    const symBegun = beginTargetedParseRequest(medApplied.state, 'symptoms');
    const symResult = parseTargetedField('symptoms', 'माथा भारी है', {
      draft: symBegun.state.visit,
      source: 'browser',
      origin: symBegun.origin,
      vocabulary: vocab,
    });
    const symApplied = tryApplyTargetedParseResult(symBegun.state, symResult);
    expect(symApplied.outcome).toBe('applied');
    expect(symApplied.state.visit.symptoms.value).toEqual(['swelling', 'headache']);
    expect(symApplied.state.visit.symptoms.findings).toEqual([
      { concept: 'swelling', status: 'present', context: 'reported', evidence: ['सूजन है'] },
      { concept: 'headache', status: 'present', context: 'reported', evidence: ['माथा भारी है'] },
    ]);
  });
});

describe('P2 Personalized Vocabulary: immutability & bounded recognition hints (PV-T13, PV-T14, PV-T19)', () => {
  it('PV-T13: mid-recording vocabulary changes leave in-flight voiceCapture hints and ParseContext.vocabulary immutable', async () => {
    let resolveMic!: (stream: { getTracks(): Array<{ stop(): void }> }) => void;
    const micPromise = new Promise<{ getTracks(): Array<{ stop(): void }> }>((resolve) => {
      resolveMic = resolve;
    });

    const mutableEntries: VocabularyEntry[] = [
      makeEntry('v1', 'ताकत की गोली', { kind: 'medicine', code: 'IFA' }),
      makeEntry('n1', 'बड़ी दीदी', { kind: 'beneficiary', beneficiaryId: 'P01' }),
    ];
    const mutableSnapshot: PersistedSnapshot = {
      schemaVersion: 1,
      beneficiaries,
      workingDraft: null,
      savedVisits: [],
      outbox: [],
      remoteVisits: [],
      consent: 'granted',
      settings: { simulatedOffline: false },
      vocabulary: {
        version: 1,
        scopes: {
          'asha-1': mutableEntries,
        },
      },
    };
    const capturedParseVocab = selectActiveVocabulary(mutableSnapshot, 'asha-1');
    let liveVocab: VocabularySnapshot = capturedParseVocab;

    const recognizer = makeFakeRecognizer();
    const synthesis = makeSynthesis();
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    controller.start(ben('P01'), 'granted');

    const voice = createVoiceCapture({
      recognizer,
      synthesis,
      controller,
      isOnline: () => true,
      capabilities: () => SUPPORTED,
      requestMicrophone: () => micPromise,
      getVocabulary: () => liveVocab,
    });

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);

    // Mutate live vocabulary and source snapshot BEFORE microphone permission resolves
    mutableEntries.push(makeEntry('v2', 'चक्कर आना', { kind: 'symptom', code: 'blurred_vision' }));
    liveVocab = makeVocab([makeEntry('v3', 'नया शब्द', { kind: 'symptom', code: 'fever' })], 2);

    resolveMic({ getTracks: () => [{ stop: vi.fn() }] });
    await Promise.resolve();
    await Promise.resolve();

    expect(recognizer.startedStreamCalls).toHaveLength(1);
    expect(recognizer.startedStreamCalls[0]!.hints).toEqual(['ताकत की गोली']);
    expect(recognizer.startedStreamCalls[0]!.hints).not.toContain('बड़ी दीदी');
    expect(recognizer.startedStreamCalls[0]!.hints).not.toContain('नया शब्द');

    // In-flight ParseContext.vocabulary captured earlier was unaffected by source mutation
    expect(Object.isFrozen(capturedParseVocab)).toBe(true);
    expect(Object.isFrozen(capturedParseVocab.entries)).toBe(true);
    expect(capturedParseVocab.entries.map((e) => e.alias)).toEqual(['ताकत की गोली', 'बड़ी दीदी']);
    expect(parseWith('चक्कर आना है', capturedParseVocab).fields.symptoms.state).toBe('missing');

    // Assistant capture also freezes hints at startAssistant invocation time
    voice.cancel();
    let resolveAssistantMic!: (stream: { getTracks(): Array<{ stop(): void }> }) => void;
    const assistantVoice = createVoiceCapture({
      recognizer,
      synthesis,
      controller,
      isOnline: () => true,
      capabilities: () => SUPPORTED,
      requestMicrophone: () => new Promise((resolve) => { resolveAssistantMic = resolve; }),
      getVocabulary: () => liveVocab,
    });
    expect(assistantVoice.startAssistant?.({ consentGranted: true, onFinal: vi.fn() })).toBe(true);
    liveVocab = makeVocab([makeEntry('v4', 'बदला हुआ शब्द', { kind: 'medicine', code: 'TT' })], 3);
    resolveAssistantMic({ getTracks: () => [{ stop: vi.fn() }] });
    await Promise.resolve();
    await Promise.resolve();

    expect(recognizer.startedStreamCalls).toHaveLength(2);
    expect(recognizer.startedStreamCalls[1]!.hints).toEqual(['नया शब्द']);
    assistantVoice.cancelAssistant?.();
  });

  it('PV-T14: applies bounded deduplicated SpeechRecognitionPhrase hints at boost 6, falls back safely when unsupported, and never leaks hints to local recognizer', async () => {
    const constructed: Array<{ phrase: string; boost: number }> = [];
    class FakePhrase {
      constructor(readonly phrase: string, readonly boost: number) {
        constructed.push({ phrase, boost });
      }
    }
    vi.stubGlobal('window', { SpeechRecognitionPhrase: FakePhrase });

    const rec = { phrases: [] as unknown[] };
    const overLimitHints = [
      'IFA', // duplicates built-in in medicinesGiven
      '  ताकत   की गोली  ',
      'ताकत की गोली', // duplicate after normalization
      ...Array.from({ length: 20 }, (_, i) => `दवा प्रकार ${i + 1}`),
    ];
    expect(applyMedicalPhrases(rec, 'medicinesGiven', overLimitHints)).toBe(true);

    const builtInCount = MEDICAL_PHRASES_BY_CONTEXT.medicinesGiven!.length;
    expect(constructed).toHaveLength(builtInCount + MAX_RECOGNITION_HINTS);
    const added = constructed.slice(builtInCount);
    expect(added[0]).toEqual({ phrase: 'ताकत की गोली', boost: 6 });
    expect(added.every((item) => item.boost === 6)).toBe(true);
    expect(added.some((item) => item.phrase === 'IFA')).toBe(false);

    // Unsupported when SpeechRecognitionPhrase absent or phrases property missing
    expect(applyMedicalPhrases({}, 'medicinesGiven', ['ताकत की गोली'])).toBe(false);
    vi.stubGlobal('window', {});
    expect(applyMedicalPhrases({ phrases: [] }, 'medicinesGiven', ['ताकत की गोली'])).toBe(false);

    // Browser recognizer forwards hints and retries cleanly on phrases-not-supported
    vi.useFakeTimers();
    const assignedPhrases: Array<Array<{ phrase: string; boost: number }>> = [];
    vi.stubGlobal('window', { SpeechRecognitionPhrase: FakePhrase });
    class FakeBrowserRec implements BrowserRecognitionLike {
      static instances: FakeBrowserRec[] = [];
      lang = '';
      interimResults = false;
      continuous = true;
      maxAlternatives = 0;
      onstart: (() => void) | null = null;
      onaudiostart: (() => void) | null = null;
      onsoundstart: (() => void) | null = null;
      onspeechstart: (() => void) | null = null;
      onspeechend: (() => void) | null = null;
      onsoundend: (() => void) | null = null;
      onaudioend: (() => void) | null = null;
      onnomatch: (() => void) | null = null;
      onresult: ((event: BrowserRecognitionEventLike) => void) | null = null;
      onerror: ((event: BrowserRecognitionErrorEventLike) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() {
        Object.defineProperty(this, 'phrases', {
          configurable: true,
          get: () => [],
          set: (val: Array<{ phrase: string; boost: number }>) => { assignedPhrases.push(val); },
        });
        FakeBrowserRec.instances.push(this);
      }
      start(): void {}
      stop(): void {}
      abort(): void {}
    }

    const snapshots: RecordingSnapshot[] = [];
    const browserRec = createBrowserRecognizer({
      Recognition: FakeBrowserRec as unknown as new () => BrowserRecognitionLike,
    });
    expect(browserRec.start(
      { recordingId: 'r-hints', isOnline: () => true, context: 'medicinesGiven', hints: ['ताकत की गोली'] },
      (s) => snapshots.push(s),
    )).toBe(true);
    expect(assignedPhrases).toHaveLength(1);
    expect(assignedPhrases[0]!.at(-1)).toEqual({ phrase: 'ताकत की गोली', boost: 6 });

    FakeBrowserRec.instances[0]!.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript: 'ताकत की गोली दे दी' }], { isFinal: true })],
    });
    FakeBrowserRec.instances[0]!.onerror?.({ error: 'phrases-not-supported' });
    vi.advanceTimersByTime(0);

    expect(FakeBrowserRec.instances).toHaveLength(2);
    expect(assignedPhrases).toHaveLength(1);
    expect(snapshots.at(-1)?.finalText).toBe('ताकत की गोली दे दी');
    browserRec.cancel();

    // Preferred recognizer strips hints and non-generic context when choosing local recognizer
    vi.useRealTimers();
    vi.resetModules();
    const localStartWithStream = vi.fn<NonNullable<LiveRecognizer['startWithStream']>>(() => true);
    const browserStart = vi.fn<LiveRecognizer['start']>(() => true);
    vi.doMock('../../src/services/speech/localStatus', () => ({
      localCaptureSupported: () => true,
      getLocalSpeechStatus: () => ({ state: 'ready', model: 'small' }),
    }));
    vi.doMock('../../src/services/speech/localRecognizer', () => ({
      createLocalRecognizer: () => ({
        start: vi.fn(() => false),
        startWithStream: localStartWithStream,
        stop: vi.fn(),
        cancel: vi.fn(),
        isActive: () => false,
      }),
    }));
    vi.doMock('../../src/services/speech/recognition', () => ({
      createBrowserRecognizer: () => ({
        start: browserStart,
        stop: vi.fn(),
        cancel: vi.fn(),
        isActive: () => false,
      }),
    }));

    const { createPreferredRecognizer } = await import('../../src/services/speech/preferredRecognizer');
    const preferred = createPreferredRecognizer();
    const fakeStream = { getTracks: () => [{ stop: vi.fn() }] };
    expect(preferred.startWithStream!(
      { recordingId: 'pref-1', isOnline: () => true, context: 'symptoms', hints: ['माथा भारी', 'ताकत की गोली'] },
      vi.fn(),
      fakeStream,
    )).toBe(true);
    expect(localStartWithStream).toHaveBeenCalledTimes(1);
    const localOpts = localStartWithStream.mock.calls[0]![0];
    expect(localOpts).toEqual({ recordingId: 'pref-1', isOnline: expect.any(Function), context: 'symptoms' });
    expect('hints' in localOpts).toBe(false);

    // Without stream, browser recognizer receives full options including hints
    preferred.cancel();
    expect(preferred.start(
      { recordingId: 'pref-2', isOnline: () => true, context: 'symptoms', hints: ['माथा भारी'] },
      vi.fn(),
    )).toBe(true);
    expect(browserStart).toHaveBeenCalledWith(
      expect.objectContaining({ recordingId: 'pref-2', context: 'symptoms', hints: ['माथा भारी'] }),
      expect.any(Function),
    );
  });

  it('PV-T19: never leaks beneficiary nicknames or PII into recognition hints across contexts and assistant capture', () => {
    const entries: VocabularyEntry[] = [
      makeEntry('b1', 'बड़ी दीदी', { kind: 'beneficiary', beneficiaryId: 'P01' }),
      makeEntry('b2', 'महेश की घरवाली', { kind: 'beneficiary', beneficiaryId: 'P05' }),
      makeEntry('s1', 'माथा भारी', { kind: 'symptom', code: 'headache' }),
      makeEntry('m1', 'ताकत की गोली', { kind: 'medicine', code: 'IFA' }),
      makeEntry('h1', APPROVED_MEDICAL_HINT_TERMS[0]!, { kind: 'hint', term: APPROVED_MEDICAL_HINT_TERMS[0]! }),
    ];
    const vocab = makeVocab(entries);

    expect(vocabularyScopeFor({ ashaId: 'asha-42' })).toBe('asha-42');
    expect(vocabularyScopeFor(null)).toBe('local-demo');

    expect(selectRecognitionHints(vocab, 'visit_summary')).toEqual(['माथा भारी', 'ताकत की गोली', 'BP']);
    expect(selectRecognitionHints(vocab, 'assistant')).toEqual(['माथा भारी', 'ताकत की गोली', 'BP']);
    expect(selectRecognitionHints(vocab, 'symptoms')).toEqual(['माथा भारी', 'BP']);
    expect(selectRecognitionHints(vocab, 'medicinesGiven')).toEqual(['ताकत की गोली', 'BP']);
    for (const ctx of ['bp', 'monthsPregnant', 'followUpDate', 'confirmation']) {
      expect(selectRecognitionHints(vocab, ctx)).toEqual(['BP']);
    }

    const recognizer = makeFakeRecognizer();
    const synthesis = makeSynthesis();
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => undefined });
    const voice = createVoiceCapture({
      recognizer,
      synthesis,
      controller,
      isOnline: () => true,
      capabilities: () => SUPPORTED,
      getVocabulary: () => vocab,
    });

    // Clinical capture never includes beneficiary nicknames
    controller.start(ben('P01'), 'granted');
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(recognizer.startedCalls[0]!.hints).toEqual(['माथा भारी', 'ताकत की गोली', 'BP']);
    expect(recognizer.startedCalls[0]!.hints).not.toContain('बड़ी दीदी');
    expect(recognizer.startedCalls[0]!.hints).not.toContain('महेश की घरवाली');
    voice.cancel();

    // Assistant capture strips beneficiary nicknames even if explicitly passed in AssistantCaptureOptions.hints
    expect(voice.startAssistant?.({
      consentGranted: true,
      onFinal: vi.fn(),
      hints: ['बड़ी दीदी', 'महेश की घरवाली', 'अतिरिक्त चिकित्सा संकेत'],
    })).toBe(true);
    const assistantHints = recognizer.startedCalls[1]!.hints ?? [];
    expect(assistantHints).toEqual(['माथा भारी', 'ताकत की गोली', 'BP', 'अतिरिक्त चिकित्सा संकेत']);
    expect(assistantHints).not.toContain('बड़ी दीदी');
    expect(assistantHints).not.toContain('महेश की घरवाली');
    voice.cancelAssistant?.();
  });
});
