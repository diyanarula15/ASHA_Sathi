import { describe, expect, it, vi } from 'vitest';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../src/services/speech/contracts';

function setup(requestMicrophone: () => Promise<{ getTracks(): Array<{ stop(): void }> }>) {
  let active = false;
  const recognizer = {
    start: vi.fn((options: unknown, update: (snapshot: RecordingSnapshot) => void) => {
      void options;
      void update;
      active = true;
      return true;
    }),
    stop: vi.fn(), cancel: vi.fn(() => { active = false; }), isActive: () => active,
  };
  const synthesis = { speak: vi.fn<SpeechSynthesisProvider['speak']>(async () => undefined), cancel: vi.fn(), getVoices: () => [] };
  const controller = createVisitController({ clock: fixedClock });
  controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');
  const voice = createVoiceCapture({
    recognizer, synthesis, controller, isOnline: () => true,
    capabilities: () => ({ recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true }),
    requestMicrophone,
  });
  return { controller, recognizer, voice };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('P0 explicit microphone permission gate', () => {
  it('requests audio after start and stops every track before recognition starts', async () => {
    const stop = vi.fn();
    const h = setup(async () => ({ getTracks: () => [{ stop }] }));
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.recognizer.start).not.toHaveBeenCalled();
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(h.recognizer.start).toHaveBeenCalledTimes(1);
  });

  it('locks a pending request and stops a stream that resolves after cancellation', async () => {
    let resolve!: (stream: { getTracks(): Array<{ stop(): void }> }) => void;
    const stop = vi.fn();
    const h = setup(() => new Promise((done) => { resolve = done; }));
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    h.voice.cancel();
    resolve({ getTracks: () => [{ stop }] });
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(h.recognizer.start).not.toHaveBeenCalled();
  });

  it('does not request permission before consent', () => {
    const requestMicrophone = vi.fn(async () => ({ getTracks: () => [] }));
    const h = setup(requestMicrophone);
    h.controller.revokeConsent();
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(requestMicrophone).not.toHaveBeenCalled();
  });

  it('invalidates a pending request when the visit changes and allows the new visit to start', async () => {
    const pending: Array<(stream: { getTracks(): Array<{ stop(): void }> }) => void> = [];
    const requestMicrophone = vi.fn(() => new Promise<{ getTracks(): Array<{ stop(): void }> }>((resolve) => pending.push(resolve)));
    const stop = vi.fn();
    const h = setup(requestMicrophone);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.controller.reset();
    h.controller.start(createBeneficiaries(fixedClock)[1]!, 'granted');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    pending[0]!({ getTracks: () => [{ stop }] });
    pending[1]!({ getTracks: () => [{ stop }] });
    await flush();
    expect(requestMicrophone).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(h.recognizer.start).toHaveBeenCalledTimes(1);
  });

  it('times out after 15 seconds and stops a stream that resolves afterward', async () => {
    let resolve!: (stream: { getTracks(): Array<{ stop(): void }> }) => void;
    const stop = vi.fn();
    const h = setup(() => new Promise((done) => { resolve = done; }));
    vi.useFakeTimers();
    try {
      expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(h.voice.getState().recording?.error?.code).toBe('connection-timeout');
      resolve({ getTracks: () => [{ stop }] });
      await Promise.resolve();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(h.recognizer.start).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps denial to sticky permission-denied without retaining exception text', async () => {
    const error = Object.assign(new Error('private browser detail'), { name: 'NotAllowedError' });
    const h = setup(async () => { throw error; });
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    await flush();
    expect(h.voice.getState().availability).toBe('permission-denied');
    expect(h.voice.getState().recording?.error?.code).toBe('not-allowed');
    expect(h.voice.getState().recording).not.toHaveProperty('message');
    expect(h.recognizer.start).not.toHaveBeenCalled();
  });
});
