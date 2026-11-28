import { describe, expect, it, vi } from 'vitest';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../src/services/speech/contracts';

function setup() {
  let update: ((snapshot: RecordingSnapshot) => void) | null = null;
  let active = false;
  const makeSnapshot = (status: RecordingSnapshot['status']): RecordingSnapshot => ({
    recordingId: 'p0-recording', status, finalText: '', interimText: '', soundDetected: null,
    elapsedMs: 0, runCount: 1, endReason: null, error: null,
  });
  const recognizer = {
    start: vi.fn((_options: unknown, callback: (snapshot: RecordingSnapshot) => void) => {
      update = callback;
      active = true;
      callback(makeSnapshot('connecting'));
      return true;
    }),
    stop: vi.fn(),
    cancel: vi.fn(() => { active = false; }),
    isActive: () => active,
    deliver: (status: RecordingSnapshot['status']) => update?.(makeSnapshot(status)),
  };
  const synthesis = { speak: vi.fn<SpeechSynthesisProvider['speak']>(async () => undefined), cancel: vi.fn(), getVoices: () => [] };
  const controller = createVisitController({ clock: fixedClock });
  controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');
  const voice = createVoiceCapture({
    recognizer, synthesis, controller, isOnline: () => true,
    capabilities: () => ({ recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true }),
    createId: () => 'id-1',
  });
  return { controller, recognizer, synthesis, voice };
}

describe('P0 voice initialization lifecycle', () => {
  it('commits the causal start before publishing connecting and survives the synchronous update', () => {
    const { recognizer, synthesis, voice } = setup();
    const updates: string[] = [];
    voice.subscribe(() => updates.push(voice.getState().recording?.status ?? 'idle'));

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(updates).toContain('connecting');
    expect(voice.getState().recording?.status).toBe('connecting');
    expect(voice.getState().listening).toEqual({ kind: 'visit_summary' });
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).not.toHaveBeenCalled();
    expect(recognizer.stop).not.toHaveBeenCalled();
    expect(synthesis.cancel.mock.invocationCallOrder[0]).toBeLessThan(recognizer.start.mock.invocationCallOrder[0]!);
  });

  it('cancels only on explicit cancel while connecting and drops any late recognition callback', () => {
    const { controller, recognizer, voice } = setup();
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    voice.cancel();

    expect(recognizer.cancel).toHaveBeenCalledTimes(1);
    expect(recognizer.stop).not.toHaveBeenCalled();
    expect(voice.getState().listening).toBeNull();
    recognizer.deliver('completed');
    expect(controller.getSnapshot().phase).toBe('ready');
  });

  it('does not let a late TTS rejection cancel a newer microphone start', async () => {
    const { recognizer, synthesis, voice } = setup();
    let rejectSpeech!: (error: Error) => void;
    synthesis.speak.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectSpeech = reject; }));
    const speech = voice.speak({ sessionId: 'visit-1', language: 'hi-IN', text: 'नमस्ते' });
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    rejectSpeech?.(new Error('cancelled by microphone start'));
    await expect(speech).rejects.toThrow('cancelled by microphone start');

    expect(recognizer.isActive()).toBe(true);
    expect(voice.getState().recording?.status).toBe('connecting');
    expect(recognizer.cancel).not.toHaveBeenCalled();
  });
});
