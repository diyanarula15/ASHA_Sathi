import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';
import { setLang } from '../../src/i18n/locale';

afterEach(() => act(() => setLang('hi')));

function setup() {
  let deliver: ((snapshot: RecordingSnapshot) => void) | null = null;
  let active = false;
  const snapshot = (status: RecordingSnapshot['status']): RecordingSnapshot => ({
    recordingId: 'p0', status, finalText: '', interimText: '', soundDetected: null,
    elapsedMs: 0, runCount: 1, endReason: null, error: null,
  });
  const recognizer = {
    start: vi.fn((_options: unknown, update: (snapshot: RecordingSnapshot) => void) => {
      deliver = update;
      active = true;
      update(snapshot('connecting'));
      return true;
    }),
    stop: vi.fn(),
    cancel: vi.fn(() => { active = false; }),
    isActive: () => active,
    listening: () => deliver?.(snapshot('listening')),
    lateListening: () => deliver?.(snapshot('listening')),
  };
  const synthesis = { speak: vi.fn(async () => undefined), cancel: vi.fn(), getVoices: () => [] };
  const controller = createVisitController({ clock: fixedClock });
  controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');
  const voice = createVoiceCapture({
    recognizer, synthesis, controller, isOnline: () => true,
    capabilities: () => ({ recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true }),
  });
  const ui = render(<StrictMode><App controller={controller} voice={voice} synthesis={synthesis} clock={fixedClock} /></StrictMode>);
  // App's visibility effect cleanup runs once during StrictMode's development replay.
  recognizer.cancel.mockClear();
  recognizer.stop.mockClear();
  fireEvent.click(document.querySelector('button[data-beneficiary-id="P01"]')!);
  return { ...ui, controller, recognizer, voice };
}

describe('P0 mic initialization and gestures', () => {
  it('keeps a pointer-started recording alive through connecting and React store rerenders', () => {
    const { recognizer } = setup();
    const mic = screen.getByRole('button', { name: 'बोलना शुरू करें' });
    const stage = mic.closest('.mic-control-stage')!;
    fireEvent.pointerDown(mic, { pointerId: 1, button: 0, clientY: 100 });

    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).not.toHaveBeenCalled();
    expect(recognizer.stop).not.toHaveBeenCalled();
    expect(document.querySelector('.mic-control-button--held')).toBeInTheDocument();

    fireEvent.pointerUp(stage, { pointerId: 1 });
    expect(screen.getByRole('button', { name: 'रद्द करें' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'रद्द करें' }));
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).not.toHaveBeenCalled();
    expect(recognizer.stop).not.toHaveBeenCalled();
  });

  it('preserves explicit cancel while recognition is connecting', () => {
    const { recognizer } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'बोलना शुरू करें' }));
    fireEvent.click(screen.getByRole('button', { name: 'रद्द करें' }));
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).toHaveBeenCalledTimes(1);
    expect(recognizer.stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'बोलना शुरू करें' })).toBeInTheDocument();
  });

  it('cancels a connecting microphone on visibility change and ignores its late audio-start callback', () => {
    const { controller, recognizer, voice } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'बोलना शुरू करें' }));
    expect(voice.getState().recording?.status).toBe('connecting');
    expect(recognizer.isActive()).toBe(true);

    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    try {
      fireEvent(document, new Event('visibilitychange'));
    } finally {
      if (originalHidden) Object.defineProperty(document, 'hidden', originalHidden);
      else Reflect.deleteProperty(document, 'hidden');
    }

    expect(recognizer.cancel).toHaveBeenCalledTimes(1);
    expect(recognizer.isActive()).toBe(false);
    expect(voice.getState().listening).toBeNull();
    expect(voice.getState().recording?.status).toBe('cancelled');
    expect(controller.getSnapshot().phase).toBe('ready');

    recognizer.lateListening();
    expect(voice.getState().listening).toBeNull();
    expect(voice.getState().recording?.status).toBe('cancelled');
    expect(recognizer.isActive()).toBe(false);
    expect(screen.getByRole('button', { name: 'बोलना शुरू करें' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'रोकें' })).not.toBeInTheDocument();
  });

  it('does not stop a short tap after a later connecting-to-listening rerender', () => {
    const { recognizer } = setup();
    const mic = screen.getByRole('button', { name: 'बोलना शुरू करें' });
    const stage = mic.closest('.mic-control-stage')!;
    fireEvent.pointerDown(mic, { pointerId: 2, button: 0, clientY: 100 });
    recognizer.listening();
    fireEvent.pointerUp(stage, { pointerId: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'रोकें' }));

    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.stop).not.toHaveBeenCalled();
    expect(recognizer.cancel).not.toHaveBeenCalled();
  });

  it('keeps a Hindi-started recording alive while the interface language changes during connecting and listening', () => {
    const { recognizer, voice } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'बोलना शुरू करें' }));
    expect(voice.getState().recording?.status).toBe('connecting');

    act(() => setLang('en'));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(voice.getState().recording?.status).toBe('connecting');
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).not.toHaveBeenCalled();
    expect(recognizer.stop).not.toHaveBeenCalled();

    act(() => recognizer.listening());
    expect(voice.getState().recording?.status).toBe('listening');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    act(() => setLang('hi'));
    expect(screen.getByRole('button', { name: 'रोकें' })).toBeInTheDocument();
    expect(voice.getState().recording?.status).toBe('listening');
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).not.toHaveBeenCalled();
    expect(recognizer.stop).not.toHaveBeenCalled();
  });

  it('starts and reaches listening from the English interface', () => {
    act(() => setLang('en'));
    const { recognizer, voice } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Start speaking' }));
    expect(voice.getState().recording?.status).toBe('connecting');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    act(() => recognizer.listening());
    expect(voice.getState().recording?.status).toBe('listening');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.cancel).not.toHaveBeenCalled();
    expect(recognizer.stop).not.toHaveBeenCalled();
  });

  it('uses one start for keyboard activation and does not start-and-stop on the same activation', () => {
    const { recognizer } = setup();
    const mic = screen.getByRole('button', { name: 'बोलना शुरू करें' });
    mic.focus();
    fireEvent.keyDown(mic, { key: 'Enter' });
    fireEvent.click(mic);
    fireEvent.keyUp(mic, { key: 'Enter' });
    expect(recognizer.start).toHaveBeenCalledTimes(1);
    expect(recognizer.stop).not.toHaveBeenCalled();
    expect(recognizer.cancel).not.toHaveBeenCalled();
  });
});
