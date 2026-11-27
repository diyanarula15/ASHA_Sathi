import { describe, expect, it, vi } from 'vitest';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController, VisitWorkflowSnapshot } from '../../src/features/visit-workflow/contracts';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { ListeningContext, VoiceCapture } from '../../src/features/voice/contracts';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type {
  LiveRecognizer, RecordingSnapshot, RecordingStatus, SpeechSynthesisProvider,
} from '../../src/services/speech/contracts';
import type { ConfirmationPrompt } from '../../src/domain/confirmation';
import type { TargetedParseOrigin } from '../../src/domain/engineContracts';
import type { Beneficiary, Field } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';

const beneficiaries = createBeneficiaries(fixedClock);
const ben = (id: string): Beneficiary => beneficiaries.find((b) => b.id === id)!;

const ENDED: readonly RecordingStatus[] = ['completed', 'error', 'cancelled'];
const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true,
};
const UNSUPPORTED: SpeechCapabilities = { ...SUPPORTED, recognition: 'unsupported', recognitionSupported: false };

type PartialSnapshot = Partial<Omit<RecordingSnapshot, 'recordingId'>>;
type Update = (snapshot: RecordingSnapshot) => void;

/**
 * Hand-driven recognizer. `emit` delivers a browser event for the active run (none after cancel).
 * `late` replays through the last callback even after cancel, to prove late results are dropped.
 */
function fakeRecognizer() {
  let active = false;
  let recordingId = '';
  let deliver: Update | null = null;
  let lastUpdate: Update | null = null;
  let sequence = 0;
  const snapshot = (partial: PartialSnapshot): RecordingSnapshot => ({
    recordingId, status: 'listening', finalText: '', interimText: '', soundDetected: null,
    elapsedMs: 0, runCount: 1, endReason: null, error: null, ...partial,
  });
  const recognizer = {
    start: vi.fn((options: { recordingId: string; isOnline: () => boolean }, onUpdate: Update): boolean => {
      if (active) return false;
      active = true;
      recordingId = options.recordingId;
      sequence += 1;
      deliver = onUpdate;
      lastUpdate = onUpdate;
      return true;
    }),
    stop: vi.fn(),
    cancel: vi.fn(() => { active = false; deliver = null; }),
    isActive: () => active,
    emit(partial: PartialSnapshot & { status: RecordingStatus }) {
      if (!deliver) throw new Error('No active recording to deliver to');
      if (ENDED.includes(partial.status)) active = false;
      deliver(snapshot(partial));
    },
    late(partial: PartialSnapshot & { status: RecordingStatus }) {
      lastUpdate?.(snapshot(partial));
    },
    get runs() { return sequence; },
  };
  return recognizer;
}

type FakeRecognizer = ReturnType<typeof fakeRecognizer>;

function fakeSynthesis() {
  const speak = vi.fn(async (): Promise<void> => undefined);
  const cancel = vi.fn((): void => undefined);
  return { getVoices: (): [] => [], speak, cancel };
}

function counterIds() {
  let n = 0;
  return () => `id-${++n}`;
}

type HarnessOptions = {
  /** Wire the controller's cancelSpeech to the voice capture (the App wiring). Default true. */
  wireCancel?: boolean;
  supported?: boolean;
  online?: boolean;
};

function harness(options: HarnessOptions = {}) {
  const wireCancel = options.wireCancel ?? true;
  const net = { online: options.online ?? true };
  const recognizer: FakeRecognizer = fakeRecognizer();
  const synthesis = fakeSynthesis();
  const holder: { voice: VoiceCapture | null } = { voice: null };
  const controller: VisitController = createVisitController({
    clock: fixedClock,
    createId: counterIds(),
    cancelSpeech: () => {
      synthesis.cancel();
      if (wireCancel) holder.voice?.cancel();
    },
  });
  const voice = createVoiceCapture({
    recognizer: recognizer as unknown as LiveRecognizer,
    synthesis: synthesis as unknown as SpeechSynthesisProvider,
    controller,
    isOnline: () => net.online,
    capabilities: () => (options.supported === false ? UNSUPPORTED : SUPPORTED),
    createId: () => 'rec-1',
  });
  holder.voice = voice;
  return { voice, controller, recognizer, synthesis, net };
}

type Harness = ReturnType<typeof harness>;

const flush = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });
const snapOf = (c: VisitController): VisitWorkflowSnapshot => c.getSnapshot();
const engineOf = (c: VisitController) => c.getSnapshot().engine!;
const ctxOf = (c: VisitController) => c.getSnapshot().context!;
function targetedOrigin(c: VisitController): TargetedParseOrigin {
  const active = engineOf(c).activeParseRequest;
  if (!active || active.kind !== 'targeted') throw new Error('No targeted parse request is active');
  return active.origin;
}

/** Starts a visit for `id` with granted recording consent and runs `transcript` as a visit summary. */
async function extractVisit(h: Harness, transcript = PRIMARY_TRANSCRIPT, id = 'P01') {
  h.controller.start(ben(id), 'granted');
  expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
  h.recognizer.emit({ status: 'completed', finalText: transcript, endReason: 'silence' });
  await flush();
  return h.controller;
}

/** BP and follow-up are present, so they are confirmed first; then months is the missing field to ask. */
async function askMissingMonths(h: Harness) {
  await extractVisit(h, 'BP 130 by 90, ek hafte baad follow-up.');
  h.controller.continue(ctxOf(h.controller));
  while (h.controller.getSnapshot().phase === 'confirming') {
    h.controller.confirm({ ...engineOf(h.controller).activePrompt!, response: 'haan' });
  }
  expect(h.controller.getSnapshot().phase).toBe('asking_missing');
  expect(h.controller.getSnapshot().editingField).toBe('monthsPregnant');
}

/** Moves the extracted visit to the BP confirmation prompt and starts a confirmation recording. */
function startBpConfirmation(h: Harness): ListeningContext & { kind: 'confirmation' } {
  h.controller.continue(ctxOf(h.controller));
  const prompt = engineOf(h.controller).activePrompt!;
  const listening = { kind: 'confirmation' as const, prompt };
  expect(h.voice.start(listening)).toBe(true);
  return listening;
}

describe('voice capture: availability and refusal', () => {
  it('without recording consent start refuses and the recognizer is never started', () => {
    const h = harness();
    h.controller.start(ben('P01'));
    expect(h.voice.getState().availability).toBe('no-consent');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).not.toHaveBeenCalled();
    expect(h.voice.getState().listening).toBeNull();
  });

  it('declined consent also refuses without touching the microphone', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'declined');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).not.toHaveBeenCalled();
  });

  it('offline refuses and reports offline availability', () => {
    const h = harness({ online: false });
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.getState().availability).toBe('offline');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).not.toHaveBeenCalled();
  });

  it('unsupported recognition refuses and reports unsupported availability', () => {
    const h = harness({ supported: false });
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.getState().availability).toBe('unsupported');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).not.toHaveBeenCalled();
  });

  it('a not-allowed error makes permission-denied sticky and refuses later starts', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'error', error: { code: 'not-allowed', recoverable: false } });
    expect(h.voice.getState().availability).toBe('permission-denied');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).toHaveBeenCalledTimes(1);
  });

  it('an audio-capture error makes microphone-unavailable sticky', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    h.recognizer.emit({ status: 'error', error: { code: 'audio-capture', recoverable: false } });
    expect(h.voice.getState().availability).toBe('microphone-unavailable');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
  });

  it('start refuses while the recognizer is already active', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).toHaveBeenCalledTimes(1);
  });

  it('a confirmation context is refused when the prompt is not the active one', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    const prompt: ConfirmationPrompt = { draftId: 'x', beneficiaryId: 'P01', sessionId: 'y', promptId: 'z', field: 'bp', version: 0, valueKey: 'k' };
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(false);
    expect(h.recognizer.start).not.toHaveBeenCalled();
    const stale = { kind: 'confirmation' as const, prompt: { ...engineOf(h.controller).activePrompt!, promptId: 'nope' } };
    expect(h.voice.start(stale)).toBe(false);
  });

  it('start cancels speech before the recognizer is started', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const cancelOrder = h.synthesis.cancel.mock.invocationCallOrder[0]!;
    const startOrder = h.recognizer.start.mock.invocationCallOrder[0]!;
    expect(cancelOrder).toBeLessThan(startOrder);
  });
});

describe('voice capture: visit summary and confirmation routing', () => {
  it('a final visit summary extracts the candidates and confirms nothing', async () => {
    const h = harness();
    const c = await extractVisit(h);
    expect(c.getSnapshot().phase).toBe('extracted');
    const visit = engineOf(c).visit;
    expect(visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(visit.monthsPregnant.value).toBe(7);
    expect(visit.followUpDate.value).not.toBeNull();
    for (const field of ['bp', 'monthsPregnant', 'followUpDate'] as const) {
      expect(visit[field].state).not.toBe('confirmed');
    }
    expect(h.voice.getState().listening).toBeNull();
  });

  it('spoken "haan" confirms only the active field', async () => {
    const h = harness();
    await extractVisit(h);
    startBpConfirmation(h);
    h.recognizer.emit({ status: 'completed', finalText: 'haan', endReason: 'stopped' });
    const visit = engineOf(h.controller).visit;
    expect(visit.bp.state).toBe('confirmed');
    expect(visit.monthsPregnant.state).not.toBe('confirmed');
    expect(visit.followUpDate.state).not.toBe('confirmed');
    expect(h.controller.getSnapshot().engine!.activePrompt!.field).toBe('monthsPregnant');
  });

  it('spoken "nahin" rejects the value and moves to correcting', async () => {
    const h = harness();
    await extractVisit(h);
    startBpConfirmation(h);
    h.recognizer.emit({ status: 'completed', finalText: 'nahin', endReason: 'stopped' });
    expect(h.controller.getSnapshot().phase).toBe('correcting');
    expect(h.controller.getSnapshot().editingField).toBe('bp');
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
  });

  it('"haan nahi" is ambiguous: nothing is confirmed and it counts as a failure', async () => {
    const h = harness();
    await extractVisit(h);
    const listening = startBpConfirmation(h);
    h.recognizer.emit({ status: 'completed', finalText: 'haan nahi', endReason: 'stopped' });
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
    expect(engineOf(h.controller).activePrompt!.promptId).toBe(listening.prompt.promptId);
    expect(h.voice.getState().failures).toBe(1);
  });

  it('silence and unrelated text never confirm anything', async () => {
    const h = harness();
    await extractVisit(h);
    startBpConfirmation(h);
    h.recognizer.emit({ status: 'error', error: { code: 'no-speech', recoverable: true } });
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');

    h.voice.start({ kind: 'confirmation', prompt: engineOf(h.controller).activePrompt! });
    h.recognizer.emit({ status: 'completed', finalText: 'kuch aur baat hai', endReason: 'stopped' });
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
    expect(h.voice.getState().failures).toBe(2);
  });

  it('the app\'s own prompt text recognized as the answer does not confirm', async () => {
    const h = harness();
    await extractVisit(h);
    startBpConfirmation(h);
    h.recognizer.emit({ status: 'completed', finalText: 'BP एक सौ तीस बाय नब्बे। सही है?', endReason: 'stopped' });
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
  });

  it('an old prompt answer delivered after the prompt changed is rejected by the domain', async () => {
    // No cancel wiring: this isolates the domain's prompt check from the capture's own guard.
    const h = harness({ wireCancel: false });
    await extractVisit(h);
    const listening = startBpConfirmation(h);
    h.controller.editCandidate('bp', {
      value: { systolic: 120, diastolic: 80 }, state: 'needs_confirmation', source: 'typed',
      evidence: ['BP 120 by 80'], version: 0, confirmedVersion: null, confirmedAt: null,
    } as Field<{ systolic: number; diastolic: number }>, ctxOf(h.controller));
    expect(engineOf(h.controller).activePrompt!.promptId).not.toBe(listening.prompt.promptId);
    h.recognizer.emit({ status: 'completed', finalText: 'haan', endReason: 'stopped' });
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
    expect(engineOf(h.controller).visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
  });

  it('a late "haan" after BP was edited to 120/80 never confirms the new value', async () => {
    const h = harness();
    await extractVisit(h);
    startBpConfirmation(h);
    h.controller.editCandidate('bp', {
      value: { systolic: 120, diastolic: 80 }, state: 'needs_confirmation', source: 'typed',
      evidence: ['BP 120 by 80'], version: 0, confirmedVersion: null, confirmedAt: null,
    } as Field<{ systolic: number; diastolic: number }>, ctxOf(h.controller));
    h.recognizer.late({ status: 'completed', finalText: 'haan', endReason: 'stopped' });
    expect(engineOf(h.controller).visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
  });

  it('"नहीं, एक सौ बीस बाय अस्सी" corrects BP to 120/80 that still needs confirmation', async () => {
    const h = harness();
    await extractVisit(h);
    startBpConfirmation(h);
    h.recognizer.emit({ status: 'completed', finalText: 'नहीं, एक सौ बीस बाय अस्सी', endReason: 'stopped' });
    await flush();
    const engine = engineOf(h.controller);
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(engine.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(engine.visit.bp.state).toBe('needs_confirmation');
    expect(engine.activePrompt!.field).toBe('bp');
  });

  it('a missing-field answer "Saat mahine" updates only monthsPregnant', async () => {
    const h = harness();
    await extractVisit(h, 'BP 130 by 90, ek hafte baad follow-up.');
    await askMissingMonths(h);
    const before = engineOf(h.controller).visit;
    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
    h.recognizer.emit({ status: 'completed', finalText: 'Saat mahine', endReason: 'stopped' });
    await flush();
    const after = engineOf(h.controller).visit;
    expect(after.monthsPregnant.value).toBe(7);
    expect(after.bp).toEqual(before.bp);
    expect(after.followUpDate).toEqual(before.followUpDate);
  });

  it('two failed field attempts send the controller to manual_field_entry', async () => {
    const h = harness();
    await askMissingMonths(h);
    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
    h.recognizer.emit({ status: 'error', error: { code: 'no-speech', recoverable: true } });
    expect(h.voice.getState().failures).toBe(1);
    expect(h.controller.getSnapshot().phase).toBe('asking_missing');

    expect(h.voice.start({ kind: 'field_answer', origin: targetedOrigin(h.controller) })).toBe(true);
    h.recognizer.emit({ status: 'error', error: { code: 'no-speech', recoverable: true } });
    expect(h.voice.getState().failures).toBe(2);
    expect(h.controller.getSnapshot().phase).toBe('manual_field_entry');
  });
});

describe('voice capture: cancellation, identity and recovery', () => {
  it('speak() cancels an active recording before synthesis starts', async () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.recognizer.emit({ status: 'listening', interimText: 'BP' });
    await h.voice.speak({ sessionId: 's1', language: 'hi-IN', text: 'नमस्ते' });
    expect(h.recognizer.cancel).toHaveBeenCalled();
    expect(h.recognizer.cancel.mock.invocationCallOrder[0]!)
      .toBeLessThan(h.synthesis.speak.mock.invocationCallOrder[0]!);
    expect(h.synthesis.speak).toHaveBeenCalledTimes(1);
    expect(h.voice.getState().listening).toBeNull();
    expect(h.voice.getState().recording?.status).toBe('cancelled');
  });

  it('a late final from P01 after discard and a P05 start never touches P05', async () => {
    const h = harness({ wireCancel: false });
    h.controller.start(ben('P01'), 'granted');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.controller.discard();
    h.controller.start(ben('P05'), 'granted');
    h.recognizer.emit({ status: 'completed', finalText: PRIMARY_TRANSCRIPT, endReason: 'silence' });
    await flush();
    const snap = snapOf(h.controller);
    expect(snap.beneficiary?.id).toBe('P05');
    expect(snap.phase).toBe('ready');
    expect(engineOf(h.controller).visit.bp.value).toBeNull();
    expect(h.voice.getState().listening).toBeNull();
  });

  it('a late final after discard is dropped by the cancel guard as well', async () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    h.controller.discard();
    h.controller.start(ben('P05'), 'granted');
    h.recognizer.late({ status: 'completed', finalText: PRIMARY_TRANSCRIPT, endReason: 'silence' });
    await flush();
    expect(snapOf(h.controller).phase).toBe('ready');
    expect(engineOf(h.controller).visit.bp.value).toBeNull();
  });

  it('a reset during recording drops the late result', async () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    h.controller.reset();
    h.recognizer.late({ status: 'completed', finalText: PRIMARY_TRANSCRIPT, endReason: 'silence' });
    await flush();
    expect(snapOf(h.controller).phase).toBe('idle');
    expect(snapOf(h.controller).engine).toBeNull();
    expect(h.voice.getState().listening).toBeNull();
  });

  it('empty final with interim text sets recoveredText, submits nothing and counts a failure', async () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    h.recognizer.emit({ status: 'completed', finalText: '', interimText: 'BP एक सौ तीस', endReason: 'silence' });
    await flush();
    const state = h.voice.getState();
    expect(state.recoveredText).toBe('BP एक सौ तीस');
    expect(state.failures).toBe(1);
    expect(snapOf(h.controller).phase).toBe('ready');
    expect(engineOf(h.controller).visit.bp.value).toBeNull();
    h.voice.clearRecovered();
    expect(h.voice.getState().recoveredText).toBeNull();
  });

  it('a network error keeps the recognized text in recoveredText and submits nothing', async () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    h.recognizer.emit({
      status: 'error', finalText: 'Saat mahine', interimText: 'BP 130', error: { code: 'network', recoverable: true },
    });
    await flush();
    const state = h.voice.getState();
    expect(state.recoveredText).toBe('Saat mahine BP 130');
    expect(state.failures).toBe(1);
    expect(snapOf(h.controller).phase).toBe('ready');
    expect(engineOf(h.controller).visit.bp.value).toBeNull();
  });

  it('a not-allowed error sets permission-denied and later starts are refused', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    h.recognizer.emit({ status: 'error', error: { code: 'not-allowed', recoverable: false } });
    expect(h.voice.getState().availability).toBe('permission-denied');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(h.recognizer.start).toHaveBeenCalledTimes(1);
  });

  it('a failed recording keeps its listening context and visit until the next start, cancel, speak or clear', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    const listening = { kind: 'visit_summary' as const };
    expect(h.voice.start(listening)).toBe(true);
    h.recognizer.emit({ status: 'error', finalText: 'BP', error: { code: 'network', recoverable: true } });
    let state = h.voice.getState();
    expect(state.listening).toBe(listening);
    expect(state.visit).toEqual(ctxOf(h.controller));
    expect(state.recoveredText).toBe('BP');
    expect(state.recording?.status).toBe('error');

    h.voice.clearRecovered();
    state = h.voice.getState();
    expect(state.listening).toBeNull();
    expect(state.visit).toBeNull();
    expect(state.recoveredText).toBeNull();
  });

  it('a no-speech failure keeps the listening context and cleared by a new start only when it starts', () => {
    const h = harness();
    h.controller.start(ben('P01'), 'granted');
    const listening = { kind: 'visit_summary' as const };
    h.voice.start(listening);
    h.recognizer.emit({ status: 'error', error: { code: 'no-speech', recoverable: true } });
    expect(h.voice.getState().listening).toBe(listening);
    expect(h.voice.getState().failures).toBe(1);
    expect(h.voice.start(listening)).toBe(true);
    expect(h.voice.getState().listening).toEqual(listening);
    expect(h.voice.getState().failures).toBe(1);
  });

  it('cancel() clears the listening state and ignores a late result', async () => {
    const h = harness();
    await extractVisit(h, PRIMARY_TRANSCRIPT, 'P01');
    startBpConfirmation(h);
    h.voice.cancel();
    expect(h.voice.getState().listening).toBeNull();
    h.recognizer.late({ status: 'completed', finalText: 'haan', endReason: 'stopped' });
    expect(engineOf(h.controller).visit.bp.state).not.toBe('confirmed');
  });

  it('subscribe notifies on state changes and unsubscribe stops it', () => {
    const h = harness();
    const listener = vi.fn();
    const unsubscribe = h.voice.subscribe(listener);
    h.controller.start(ben('P01'), 'granted');
    h.voice.start({ kind: 'visit_summary' });
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    h.voice.cancel();
    expect(listener).not.toHaveBeenCalled();
  });
});
