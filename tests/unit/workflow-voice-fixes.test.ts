import { describe, expect, it, vi } from 'vitest';
import {
  beginTargetedParseRequest,
  initializeEngine,
  interpretConfirmationResponse,
  tryApplyTargetedParseResult,
  updateNotes,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { parseTargetedField } from '../../src/domain/parser/parseVisit';
import type { TargetedParseOrigin } from '../../src/domain/engineContracts';
import type { Beneficiary } from '../../src/domain/types';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { VoiceCapture } from '../../src/features/voice/contracts';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type {
  LiveRecognizer,
  RecordingSnapshot,
  RecordingStatus,
  SpeechSynthesisProvider,
} from '../../src/services/speech/contracts';

const beneficiaries = createBeneficiaries(fixedClock);
const ben = (id: string): Beneficiary => beneficiaries.find((b) => b.id === id)!;

const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard',
  recognitionSupported: true,
  synthesisSupported: true,
  hindiVoiceAvailable: true,
};

type PartialSnapshot = Partial<Omit<RecordingSnapshot, 'recordingId'>>;
type Update = (snapshot: RecordingSnapshot) => void;

function makeRecognizer(options: { withStream?: boolean; startReturns?: boolean } = {}) {
  let active = false;
  let recordingId = '';
  let deliver: Update | null = null;
  const startedContexts: Array<string | undefined> = [];
  const startReturns = options.startReturns ?? true;
  const snapshot = (partial: PartialSnapshot): RecordingSnapshot => ({
    recordingId,
    status: 'listening',
    finalText: '',
    interimText: '',
    soundDetected: null,
    elapsedMs: 0,
    runCount: 1,
    endReason: null,
    error: null,
    ...partial,
  });

  const startFn = vi.fn(
    (opts: { recordingId: string; isOnline: () => boolean; context?: string }, onUpdate: Update): boolean => {
      startedContexts.push(opts.context);
      if (!startReturns || active) return false;
      active = true;
      recordingId = opts.recordingId;
      deliver = onUpdate;
      return true;
    },
  );

  const recognizer: LiveRecognizer & {
    emit(partial: PartialSnapshot & { status: RecordingStatus }): void;
    startedContexts: Array<string | undefined>;
  } = {
    start: startFn,
    ...(options.withStream
      ? {
          startWithStream: vi.fn(
            (
              opts: { recordingId: string; isOnline: () => boolean; context?: string },
              onUpdate: Update,
            ): boolean => {
              startedContexts.push(opts.context);
              if (!startReturns || active) return false;
              active = true;
              recordingId = opts.recordingId;
              deliver = onUpdate;
              return true;
            },
          ),
        }
      : {}),
    stop: vi.fn(),
    cancel: vi.fn(() => {
      active = false;
      deliver = null;
    }),
    isActive: () => active,
    emit(partial: PartialSnapshot & { status: RecordingStatus }) {
      if (!deliver) throw new Error('No active recording to deliver to');
      if (partial.status === 'completed' || partial.status === 'error' || partial.status === 'cancelled') {
        active = false;
      }
      deliver(snapshot(partial));
    },
    startedContexts,
  };

  return recognizer;
}

function makeHarness(options: {
  withStream?: boolean;
  startReturns?: boolean;
  requestMicrophone?: () => Promise<{ getTracks(): Array<{ stop(): void }> }>;
} = {}) {
  let n = 0;
  const recognizer = makeRecognizer({ withStream: options.withStream, startReturns: options.startReturns });
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  const holder: { voice: VoiceCapture | null } = { voice: null };
  const controller: VisitController = createVisitController({
    clock: fixedClock,
    createId: () => `id-${++n}`,
    cancelSpeech: () => {
      synthesis.cancel();
      holder.voice?.cancel();
    },
  });
  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => true,
    capabilities: () => SUPPORTED,
    createId: () => `rec-${++n}`,
    ...(options.requestMicrophone ? { requestMicrophone: options.requestMicrophone } : {}),
  });
  holder.voice = voice;
  return { controller, voice, recognizer, synthesis };
}

const flush = () => new Promise<void>((resolve) => {
  setTimeout(resolve, 0);
});

const ctxOf = (c: VisitController) => c.getSnapshot().context!;
const engineOf = (c: VisitController) => c.getSnapshot().engine!;
function targetedOrigin(c: VisitController): TargetedParseOrigin {
  const active = engineOf(c).activeParseRequest;
  if (!active || active.kind !== 'targeted') throw new Error('Expected active targeted request');
  return active.origin;
}

describe('interpretConfirmationResponse expanded Hindi/English phrases', () => {
  it.each([
    'हाँ जी',
    'haan ji',
    'जी',
    'ji',
    'सही है',
    'sahi hai',
    'ठीक है',
    'theek hai',
    'हाँ ठीक है',
    'बिल्कुल सही',
    'bilkul sahi',
    'correct',
    'ok',
    'okay',
  ])('recognizes "%s" as yes', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('yes');
  });

  it.each([
    'नहीं गलत है',
    'nahi galat hai',
    'गलत है',
    'galat hai',
    'नहीं नहीं',
    'nahi nahi',
    'जी नहीं',
    'जी नही',
    'wrong',
    'बदलें',
    'नहीं बदलें',
  ])('recognizes "%s" as no', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('no');
  });

  it.each(['हाँ गलत है', 'yes wrong', 'haan galat hai', 'सही नहीं है'])('treats conflicting "%s" as ambiguous', (text) => {
    expect(interpretConfirmationResponse(text)).toBe('ambiguous');
  });

  it('never treats a read-back question containing सही है as yes', () => {
    expect(interpretConfirmationResponse('BP एक सौ तीस बाय नब्बे। सही है?')).toBe('none');
  });
});

describe('voice confirmation & correction routing fixes', () => {
  it('saying "नहीं, गलत है" during confirmation moves to correcting without burning the voice retry', async () => {
    const h = makeHarness();
    h.controller.start(ben('P01'), 'granted');
    await h.controller.submitTranscript('BP 130 by 90, saat mahine, ek hafte baad', 'typed', ctxOf(h.controller));
    h.controller.continue(ctxOf(h.controller));
    const prompt = engineOf(h.controller).activePrompt!;
    expect(prompt.field).toBe('bp');

    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'नहीं, गलत है', endReason: 'stopped' });
    await flush();

    const snap = h.controller.getSnapshot();
    expect(snap.phase).toBe('correcting');
    expect(snap.editingField).toBe('bp');
    expect(snap.correctionAttempts.bp).toBe(1);
    expect(snap.rejectedConfirmation).toBe(true);
    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
  });

  it.each(['जी नहीं, 120/80', 'ji nahi 120/80'])('saying "%s" during confirmation updates BP to 120/80 awaiting confirmation', async (utterance) => {
    const h = makeHarness();
    h.controller.start(ben('P01'), 'granted');
    await h.controller.submitTranscript('BP 130 by 90, saat mahine, ek hafte baad', 'typed', ctxOf(h.controller));
    h.controller.continue(ctxOf(h.controller));
    const prompt = engineOf(h.controller).activePrompt!;

    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: utterance, endReason: 'stopped' });
    await flush();

    const snap = h.controller.getSnapshot();
    expect(snap.phase).toBe('confirming');
    expect(snap.engine?.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(snap.engine?.visit.bp.state).toBe('needs_confirmation');
    expect(snap.engine?.activePrompt?.field).toBe('bp');
  });

  it('passes context hint to recognizer.start and recognizer.startWithStream', async () => {
    const stream = { getTracks: () => [{ stop: vi.fn() }] };
    const h = makeHarness({ withStream: true, requestMicrophone: async () => stream });
    h.controller.start(ben('P01'), 'granted');

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    await flush();
    expect(h.recognizer.startedContexts.at(-1)).toBe('visit_summary');

    h.recognizer.emit({ status: 'completed', finalText: 'BP 130 by 90, saat mahine, ek hafte baad', endReason: 'stopped' });
    await flush();
    h.controller.continue(ctxOf(h.controller));
    const prompt = engineOf(h.controller).activePrompt!;

    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    await flush();
    expect(h.recognizer.startedContexts.at(-1)).toBe('confirmation');

    h.recognizer.emit({ status: 'completed', finalText: 'नहीं', endReason: 'stopped' });
    await flush();
    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
    await flush();
    expect(h.recognizer.startedContexts.at(-1)).toBe('bp');
  });

  it('accepts field_answer during reviewing_optional for symptoms and medicinesGiven', async () => {
    const h = makeHarness();
    h.controller.start(ben('P01'), 'granted');
    await h.controller.submitTranscript('BP 120 by 80, saat mahine, ek hafte baad', 'typed', ctxOf(h.controller));
    h.controller.continue(ctxOf(h.controller));
    for (let i = 0; i < 3; i += 1) {
      h.controller.confirm({ ...engineOf(h.controller).activePrompt!, response: 'haan' });
    }
    expect(h.controller.getSnapshot().phase).toBe('reviewing_optional');

    expect(h.controller.editField('symptoms', ctxOf(h.controller))).toBe(true);
    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
    expect(h.recognizer.startedContexts.at(-1)).toBe('symptoms');
    h.recognizer.emit({ status: 'completed', finalText: 'सिर दर्द और सूजन है', endReason: 'stopped' });
    await flush();

    expect(h.controller.getSnapshot().phase).toBe('reviewing_optional');
    expect(h.controller.getSnapshot().editingField).toBeNull();
    expect(engineOf(h.controller).visit.symptoms.value).toEqual(['headache', 'swelling']);

    expect(h.controller.editField('medicinesGiven', ctxOf(h.controller))).toBe(true);
    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
    expect(h.recognizer.startedContexts.at(-1)).toBe('medicinesGiven');
    h.recognizer.emit({ status: 'completed', finalText: 'IFA की गोली दी', endReason: 'stopped' });
    await flush();

    expect(h.controller.getSnapshot().phase).toBe('reviewing_optional');
    expect(engineOf(h.controller).visit.medicinesGiven.value).toEqual(['IFA']);
  });

  it('does not pollute visit.notes or visit.transcript on failed or invalid targeted corrections', () => {
    const draft = createWorkingDraft(ben('P01'), { clock: fixedClock, createId: () => 'draft-1' });
    let state = updateNotes(initializeEngine(draft, 'sess-1'), 'existing note', 'initial transcript');

    const begunInvalid = beginTargetedParseRequest(state, 'bp');
    const invalidResult = parseTargetedField('bp', 'BP 13 by 90 junk words', {
      draft: begunInvalid.state.visit,
      source: 'typed',
      origin: begunInvalid.origin,
    });
    expect(invalidResult.candidate.state).toBe('invalid');
    const afterInvalid = tryApplyTargetedParseResult(begunInvalid.state, invalidResult);
    expect(afterInvalid.outcome).toBe('applied');
    expect(afterInvalid.state.visit.notes).toBe('existing note');
    expect(afterInvalid.state.visit.transcript).toBe('initial transcript');

    state = afterInvalid.state;
    const begunUnrecognized = beginTargetedParseRequest(state, 'bp');
    const unrecognizedResult = parseTargetedField('bp', 'random unheard words', {
      draft: begunUnrecognized.state.visit,
      source: 'typed',
      origin: begunUnrecognized.origin,
    });
    expect(unrecognizedResult.candidate.state).toBe('invalid');
    const afterUnrecognized = tryApplyTargetedParseResult(begunUnrecognized.state, unrecognizedResult);
    expect(afterUnrecognized.outcome).toBe('applied');
    expect(afterUnrecognized.state.visit.notes).toBe('existing note');
    expect(afterUnrecognized.state.visit.transcript).toBe('initial transcript');

    state = afterUnrecognized.state;
    const begunMissing = beginTargetedParseRequest(state, 'bp');
    const missingResult = {
      ...unrecognizedResult,
      origin: begunMissing.origin,
      candidate: {
        value: null,
        state: 'missing' as const,
        source: 'typed' as const,
        evidence: [] as string[],
        version: 1,
        confirmedVersion: null,
        confirmedAt: null,
      },
    };
    const afterMissing = tryApplyTargetedParseResult(begunMissing.state, missingResult);
    expect(afterMissing.outcome).toBe('applied');
    expect(afterMissing.state.visit.notes).toBe('existing note');
    expect(afterMissing.state.visit.transcript).toBe('initial transcript');
  });

  it('increments voiceCapture failures on NO_INFORMATION parse result from voice summary', async () => {
    const h = makeHarness();
    h.controller.start(ben('P01'), 'granted');

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'आज मौसम अच्छा है', endReason: 'stopped' });
    await flush();
    expect(h.controller.getSnapshot()).toMatchObject({ phase: 'error', error: 'NO_INFORMATION' });
    expect(h.voice.getState().failures).toBe(1);

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'कुछ समझ नहीं आया', endReason: 'stopped' });
    await flush();
    expect(h.voice.getState().failures).toBe(2);

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'BP 120 by 80', endReason: 'stopped' });
    await flush();
    expect(h.controller.getSnapshot().phase).toBe('extracted');
    expect(h.voice.getState().failures).toBe(0);
  });

  it('clears connecting recording when start or startWithStream returns false and clears recoveredContext', async () => {
    const stream = { getTracks: () => [{ stop: vi.fn() }] };
    const h = makeHarness({
      withStream: true,
      startReturns: false,
      requestMicrophone: async () => stream,
    });
    h.controller.start(ben('P01'), 'granted');

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.voice.getState().recording?.status).toBe('connecting');
    await flush();
    expect(h.voice.getState().recording).toBeNull();
    expect(h.voice.getState().listening).toBeNull();

    const h2 = makeHarness();
    h2.controller.start(ben('P01'), 'granted');
    expect(h2.voice.start({ kind: 'visit_summary' })).toBe(true);
    h2.recognizer.emit({ status: 'error', finalText: 'BP 120', error: { code: 'network', recoverable: true } });
    expect(h2.voice.getState().recoveredContext).toEqual({ kind: 'visit_summary' });
    h2.voice.clearRecovered();
    expect(h2.voice.getState().recoveredText).toBeNull();
    expect(h2.voice.getState().recoveredContext).toBeNull();
  });

  it('treats audio-too-large and invalid-audio as recoverable failures without sticky availability', () => {
    const h = makeHarness();
    h.controller.start(ben('P01'), 'granted');

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'error', error: { code: 'audio-too-large', recoverable: true } });
    expect(h.voice.getState().availability).toBe('available');
    expect(h.voice.getState().failures).toBe(1);

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'error', error: { code: 'invalid-audio', recoverable: true } });
    expect(h.voice.getState().availability).toBe('available');
    expect(h.voice.getState().failures).toBe(2);
  });

  it('preserves earlier extracted fields when returning to capture and speaking additional details', async () => {
    const h = makeHarness();
    h.controller.start(ben('P01'), 'granted');

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'BP 130 by 90, saat mahine', endReason: 'stopped' });
    await flush();
    expect(engineOf(h.controller).visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(engineOf(h.controller).visit.monthsPregnant.value).toBe(7);

    expect(h.controller.returnToCapture(ctxOf(h.controller))).toBe(true);
    expect(h.controller.getSnapshot().appendTranscript).toBe(true);

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'ek hafte baad follow-up, soojan hai', endReason: 'stopped' });
    await flush();

    const visit = engineOf(h.controller).visit;
    expect(visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(visit.monthsPregnant.value).toBe(7);
    expect(visit.followUpDate.value).toBe('2026-12-04');
    expect(visit.symptoms.value).toEqual(['swelling']);
  });
});
