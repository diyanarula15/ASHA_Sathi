import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MicControl } from '../../src/features/voice/MicControl';
import type { ListeningContext, VoiceCapture, VoiceCaptureState } from '../../src/features/voice/contracts';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../src/services/speech/contracts';

const summary: ListeningContext = { kind: 'visit_summary' };
const startLabel = 'बोलना शुरू करें';

function recording(status: RecordingSnapshot['status']): RecordingSnapshot {
  return {
    recordingId: 'recording-1', status, finalText: '', interimText: '', soundDetected: null,
    elapsedMs: 0, runCount: 1, endReason: null, error: null,
  };
}

function fakeVoice(initial: Partial<VoiceCaptureState> = {}) {
  let state: VoiceCaptureState = {
    availability: 'available', recording: null, listening: null, visit: null, failures: 0,
    recoveredText: null, recoveredContext: null, ...initial,
  };
  const listeners = new Set<() => void>();
  const voice: VoiceCapture & { set(patch: Partial<VoiceCaptureState>): void } = {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start: vi.fn(() => {
      state = { ...state, listening: summary, recording: recording('connecting') };
      listeners.forEach((listener) => listener());
      return true;
    }),
    stop: vi.fn(), cancel: vi.fn(), speak: vi.fn(async () => undefined), clearRecovered: vi.fn(),
    set(patch) { state = { ...state, ...patch }; listeners.forEach((listener) => listener()); },
  };
  return voice;
}

function renderMic(voice: VoiceCapture) {
  return render(<MicControl voice={voice} context={summary} label={startLabel} />);
}

afterEach(() => vi.useRealTimers());

describe('Phase 7C mic lifecycle regressions', () => {
  it('stops an unlocked hold released while permission is still connecting', () => {
    vi.useFakeTimers();
    const voice = fakeVoice();
    renderMic(voice);
    const button = screen.getByRole('button', { name: startLabel });
    const stage = button.closest('.mic-control-stage')!;

    act(() => fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientY: 120 }));
    act(() => vi.advanceTimersByTime(450));
    act(() => fireEvent.pointerUp(stage, { pointerId: 1, clientY: 120 }));

    expect(voice.start).toHaveBeenCalledTimes(1);
    expect(voice.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps a short tap hands-free', () => {
    vi.useFakeTimers();
    const voice = fakeVoice();
    renderMic(voice);
    const button = screen.getByRole('button', { name: startLabel });
    const stage = button.closest('.mic-control-stage')!;

    act(() => fireEvent.pointerDown(button, { button: 0, pointerId: 2, clientY: 120 }));
    act(() => vi.advanceTimersByTime(200));
    act(() => fireEvent.pointerUp(stage, { pointerId: 2, clientY: 120 }));

    expect(voice.start).toHaveBeenCalledTimes(1);
    expect(voice.stop).not.toHaveBeenCalled();
    expect(voice.cancel).not.toHaveBeenCalled();
  });

  it('keeps a slide-to-lock session running when released during connecting', () => {
    vi.useFakeTimers();
    const voice = fakeVoice();
    renderMic(voice);
    const button = screen.getByRole('button', { name: startLabel });
    const stage = button.closest('.mic-control-stage')!;

    act(() => fireEvent.pointerDown(button, { button: 0, pointerId: 4, clientY: 120 }));
    act(() => vi.advanceTimersByTime(450));
    act(() => fireEvent.pointerMove(stage, { pointerId: 4, clientY: 56 }));
    act(() => fireEvent.pointerUp(stage, { pointerId: 4, clientY: 56 }));

    expect(voice.start).toHaveBeenCalledTimes(1);
    expect(voice.stop).not.toHaveBeenCalled();
    expect(voice.cancel).not.toHaveBeenCalled();
  });

  it('aborts an in-progress press when the browser dispatches pointercancel', () => {
    const voice = fakeVoice();
    renderMic(voice);
    const button = screen.getByRole('button', { name: startLabel });
    const stage = button.closest('.mic-control-stage')!;

    act(() => fireEvent.pointerDown(button, { button: 0, pointerId: 3, clientY: 120 }));
    act(() => fireEvent.pointerCancel(stage, { pointerId: 3, clientY: 120 }));

    expect(voice.cancel).toHaveBeenCalledTimes(1);
    expect(voice.stop).not.toHaveBeenCalled();
  });

  it('shows cancelled summary text for its visit and hides it after switching patients', () => {
    let update: ((snapshot: RecordingSnapshot) => void) | undefined;
    let active = false;
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synthesis: SpeechSynthesisProvider = {
      speak: async () => undefined, cancel: vi.fn(), getVoices: () => [],
    };
    const voice = createVoiceCapture({
      controller, synthesis, isOnline: () => true,
      capabilities: () => ({ recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true }),
      recognizer: {
        start: vi.fn((_options, onUpdate) => { update = onUpdate; active = true; return true; }),
        stop: vi.fn(), cancel: vi.fn(() => { active = false; }), isActive: () => active,
      },
    });

    expect(voice.start(summary)).toBe(true);
    act(() => update?.({ ...recording('listening'), interimText: 'बीपी एक सौ तीस नब्बे' }));
    act(() => voice.cancel());
    expect(voice.getState().recoveredContext).toEqual(summary);
    const view = renderMic(voice);
    expect(screen.getByText('बीपी एक सौ तीस नब्बे')).toBeVisible();

    act(() => {
      controller.reset();
      controller.start(beneficiaries[1]!, 'granted');
    });
    expect(voice.getState().recoveredText).toBeNull();
    view.rerender(<MicControl voice={voice} context={summary} label={startLabel} />);
    expect(screen.queryByText('बीपी एक सौ तीस नब्बे')).not.toBeInTheDocument();
  });
});
