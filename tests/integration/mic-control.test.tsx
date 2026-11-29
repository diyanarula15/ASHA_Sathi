import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Capture } from '../../src/features/capture/Capture';
import { MicControl } from '../../src/features/voice/MicControl';
import type { ListeningContext, VoiceAvailability, VoiceCapture, VoiceCaptureState } from '../../src/features/voice/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { ConfirmationPrompt } from '../../src/domain/confirmation';
import { fixedClock } from '../../src/fixtures/clock';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';

type FakeVoice = VoiceCapture & { set: (patch: Partial<VoiceCaptureState>) => void };

/** Small hand-driven VoiceCapture: the test sets the state, the component only reads it. */
function fakeVoice(initial: Partial<VoiceCaptureState> = {}): FakeVoice {
  let state: VoiceCaptureState = {
    availability: 'available', recording: null, listening: null, visit: null, failures: 0, recoveredText: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(() => true),
    stop: vi.fn(),
    cancel: vi.fn(),
    speak: vi.fn(() => Promise.resolve()),
    clearRecovered: vi.fn(),
    set(patch) {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    },
  };
}

function recording(patch: Partial<RecordingSnapshot> = {}): RecordingSnapshot {
  return {
    recordingId: 'r1', status: 'idle', finalText: '', interimText: '', soundDetected: null,
    elapsedMs: 0, runCount: 1, endReason: null, error: null, ...patch,
  };
}

const prompt: ConfirmationPrompt = {
  draftId: 'd1', beneficiaryId: 'P01', sessionId: 's1', promptId: 'p1', field: 'bp', version: 1, valueKey: '130/90',
};
const otherPrompt: ConfirmationPrompt = { ...prompt, promptId: 'p2' };
const visitContext: ListeningContext = { kind: 'visit_summary' };
const confirmationContext: ListeningContext = { kind: 'confirmation', prompt };
const START = 'बोलना शुरू करें';

function renderMic(voice: VoiceCapture, context: ListeningContext = visitContext, onRecovered?: (text: string) => void) {
  return render(<MicControl voice={voice} context={context} label={START} onRecovered={onRecovered} />);
}

describe('MicControl idle and start', () => {
  it('starts recording with its listening context from the large mic button', async () => {
    const user = userEvent.setup();
    const voice = fakeVoice();
    renderMic(voice);
    const button = screen.getByRole('button', { name: START });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(voice.start).toHaveBeenCalledWith({ kind: 'visit_summary' });
  });

  it('shows connecting with a cancel control and no stop control', async () => {
    const user = userEvent.setup();
    const voice = fakeVoice({ listening: visitContext, recording: recording({ status: 'connecting' }) });
    renderMic(voice);
    await user.click(screen.getByRole('button', { name: 'रद्द करें' }));
    expect(voice.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('तैयार हो रहा है…');
    expect(screen.queryByRole('button', { name: 'रोकें' })).not.toBeInTheDocument();
  });
});

describe('MicControl listening', () => {
  it('shows the stop control, status, elapsed time and ring, and stop calls voice.stop', async () => {
    const user = userEvent.setup();
    const voice = fakeVoice({ listening: visitContext, recording: recording({ status: 'listening', elapsedMs: 65_000 }) });
    const { container } = renderMic(voice);
    expect(screen.getByRole('status')).toHaveTextContent('रिकॉर्डिंग चल रही है');
    expect(screen.getByText('1:05')).toBeVisible();
    expect(container.querySelector('.mic-control-ring')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'रोकें' }));
    expect(voice.stop).toHaveBeenCalledTimes(1);
    expect(voice.start).not.toHaveBeenCalled();
  });

  it('shows no ring outside the listening status', () => {
    const { container } = renderMic(fakeVoice({ listening: visitContext, recording: recording({ status: 'connecting' }) }));
    expect(container.querySelector('.mic-control-ring')).toBeNull();
  });

  it.each([
    [true, '● आवाज़ आ रही है'],
    [false, '○ आवाज़ नहीं आ रही'],
  ])('shows the sound chip for soundDetected=%s', (soundDetected, text) => {
    renderMic(fakeVoice({ listening: visitContext, recording: recording({ status: 'listening', soundDetected }) }));
    expect(screen.getByText(text)).toBeVisible();
  });

  it('shows no sound chip at all when soundDetected is null', () => {
    renderMic(fakeVoice({ listening: visitContext, recording: recording({ status: 'listening', soundDetected: null }) }));
    expect(screen.queryByText(/आवाज़ आ रही है|आवाज़ नहीं आ रही/)).not.toBeInTheDocument();
  });

  it('renders final text normally, interim text subtler, and the listening placeholder when both are empty', () => {
    const { rerender } = renderMic(fakeVoice({
      listening: visitContext, recording: recording({ status: 'listening', finalText: 'नमस्ते', interimText: 'बीपी एक सौ' }),
    }));
    expect(screen.getByText('नमस्ते')).toBeVisible();
    expect(screen.getByText('बीपी एक सौ', { exact: false })).toHaveClass('mic-control-interim');
    expect(screen.getByRole('status')).not.toHaveTextContent('बीपी');

    rerender(<MicControl voice={fakeVoice({ listening: visitContext, recording: recording({ status: 'listening' }) })} context={visitContext} label={START} />);
    expect(screen.getByText('सुन रहे हैं…')).toBeVisible();
  });

  it('shows processing and allows cancellation while inference is pending', () => {
    const voice = fakeVoice({ listening: visitContext, recording: recording({ status: 'stopping', finalText: 'ठीक' }) });
    renderMic(voice);
    expect(screen.getByRole('status')).toHaveTextContent('जानकारी तैयार हो रही है…');
    const cancel = screen.getByRole('button', { name: 'रद्द करें' });
    expect(cancel).toBeEnabled();
    fireEvent.click(cancel);
    expect(voice.cancel).toHaveBeenCalledTimes(1);
  });

  it('updates in place when the store changes', async () => {
    const voice = fakeVoice({ listening: visitContext, recording: recording({ status: 'listening', elapsedMs: 1_000 }) });
    renderMic(voice);
    expect(screen.getByText('0:01')).toBeVisible();
    act(() => voice.set({ recording: recording({ status: 'listening', elapsedMs: 62_000, soundDetected: false }) }));
    expect(screen.getByText('1:02')).toBeVisible();
    expect(screen.getByText('○ आवाज़ नहीं आ रही')).toBeVisible();
  });
});

describe('MicControl unavailable reasons', () => {
  it.each<[VoiceAvailability, string]>([
    ['unsupported', 'इस फ़ोन पर आवाज़ पहचान उपलब्ध नहीं है। लिखकर भरें या नमूना चलाएँ।'],
    ['offline', 'इंटरनेट नहीं है। आवाज़ पहचान बंद है; लिखकर भरें।'],
    ['no-consent', 'आवाज़ के लिए अनुमति नहीं दी गई। लिखकर भर सकती हैं।'],
    ['permission-denied', 'माइक की अनुमति नहीं मिली। लिखकर भरें।'],
    ['microphone-unavailable', 'माइक उपलब्ध नहीं है। लिखकर भरें।'],
  ])('disables the mic for %s and links the reason', async (availability, message) => {
    const user = userEvent.setup();
    const voice = fakeVoice({ availability });
    renderMic(voice);
    const button = screen.getByRole('button', { name: START });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(message);
    await user.click(button);
    expect(voice.start).not.toHaveBeenCalled();
  });

  it('shows no reason text when available', () => {
    renderMic(fakeVoice());
    expect(screen.queryByText(/लिखकर भरें/)).not.toBeInTheDocument();
  });
});

describe('MicControl failures and recovery', () => {
  it('explains a no-speech failure in the status region and emphasises manual entry after two failures', () => {
    renderMic(fakeVoice({
      listening: visitContext, failures: 2,
      recording: recording({ status: 'error', error: { code: 'no-speech', recoverable: true } }),
    }));
    expect(screen.getByRole('status')).toHaveTextContent('माइक चालू हुआ, लेकिन कोई बोलना नहीं सुना गया। फिर बोलिए।');
    expect(screen.getByText('लिखकर या अंकों से भरें')).toBeVisible();
  });

  it('explains a network failure', () => {
    renderMic(fakeVoice({
      listening: visitContext, failures: 1,
      recording: recording({ status: 'error', error: { code: 'network', recoverable: true } }),
    }));
    expect(screen.getByRole('status')).toHaveTextContent('आवाज़ सेवा से नेटवर्क कनेक्शन नहीं बन पाया या टूट गया। इंटरनेट और ब्राउज़र की सेवा जाँचें।');
    expect(screen.queryByText('लिखकर या अंकों से भरें')).not.toBeInTheDocument();
  });

  it('copies recovered text through onRecovered and clearRecovered, and does nothing else', async () => {
    const user = userEvent.setup();
    const voice = fakeVoice({ listening: visitContext, recoveredText: 'बीपी एक सौ तीस नब्बे' });
    const onRecovered = vi.fn();
    renderMic(voice, visitContext, onRecovered);
    expect(screen.getByText('पूरा नहीं सुना गया — जाँचकर लिखें')).toBeVisible();
    expect(screen.getByText('बीपी एक सौ तीस नब्बे')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'इसे लिखे हुए पाठ में डालें' }));
    expect(onRecovered).toHaveBeenCalledTimes(1);
    expect(onRecovered).toHaveBeenCalledWith('बीपी एक सौ तीस नब्बे');
    expect(voice.clearRecovered).toHaveBeenCalledTimes(1);
    expect(voice.start).not.toHaveBeenCalled();
    expect(voice.stop).not.toHaveBeenCalled();
    expect(voice.cancel).not.toHaveBeenCalled();
  });
});

describe('MicControl context matching', () => {
  it('does not show another prompt as recording', () => {
    renderMic(fakeVoice({ listening: { kind: 'confirmation', prompt: otherPrompt }, recording: recording({ status: 'listening' }) }), confirmationContext);
    expect(screen.getByRole('button', { name: 'बोलना शुरू करें' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'रोकें' })).not.toBeInTheDocument();
    expect(screen.queryByText('रिकॉर्डिंग चल रही है')).not.toBeInTheDocument();
  });

  it('does not show a different kind of recording as ours', () => {
    renderMic(fakeVoice({ listening: { kind: 'confirmation', prompt }, recording: recording({ status: 'listening' }) }), visitContext);
    expect(screen.queryByRole('button', { name: 'रोकें' })).not.toBeInTheDocument();
  });

  it('shows the recording for the same prompt', () => {
    renderMic(fakeVoice({ listening: { kind: 'confirmation', prompt }, recording: recording({ status: 'listening' }) }), confirmationContext);
    expect(screen.getByRole('button', { name: 'रोकें' })).toBeEnabled();
  });

  it('does not show another field answer request as recording', () => {
    const origin = { draftId: 'd1', beneficiaryId: 'P01', sessionId: 's1', requestId: 'q2', field: 'bp' as const, fieldVersion: 1 };
    renderMic(
      fakeVoice({ listening: { kind: 'field_answer', origin: { ...origin, requestId: 'q1' } }, recording: recording({ status: 'listening' }) }),
      { kind: 'field_answer', origin },
    );
    expect(screen.queryByRole('button', { name: 'रोकें' })).not.toBeInTheDocument();
  });
});

describe('Capture screen with voice', () => {
  it('replaces the disabled foundation mic with MicControl and writes recovered text through the controller', async () => {
    const user = userEvent.setup();
    const controller = createVisitController({ clock: fixedClock });
    controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');
    const setInput = vi.spyOn(controller, 'setTranscriptInput');
    const voice = fakeVoice({ listening: visitContext, recoveredText: 'सिर दर्द है' });
    render(<Capture snapshot={controller.getSnapshot()} controller={controller} voice={voice} />);

    expect(document.querySelector('.microphone-foundation')).toBeNull();
    await user.click(screen.getByRole('button', { name: START }));
    expect(voice.start).toHaveBeenCalledWith({ kind: 'visit_summary' });

    await user.click(screen.getByRole('button', { name: 'इसे लिखे हुए पाठ में डालें' }));
    expect(setInput).toHaveBeenCalledWith('सिर दर्द है', expect.objectContaining({ sessionId: expect.any(String) }));
    expect(voice.clearRecovered).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'नमूना चलाएँ' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'लिखकर भरें' })).toBeEnabled();
  });

  it('keeps the disabled foundation mic when no voice is passed', () => {
    const controller = createVisitController({ clock: fixedClock });
    controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');
    render(<Capture snapshot={controller.getSnapshot()} controller={controller} />);
    expect(screen.getByRole('button', { name: START })).toBeDisabled();
  });
});
