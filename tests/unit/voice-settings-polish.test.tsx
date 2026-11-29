import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Settings } from '../../src/app/Settings';
import { MicControl } from '../../src/features/voice/MicControl';
import type { ListeningContext, VoiceCapture, VoiceCaptureState } from '../../src/features/voice/contracts';
import { hi } from '../../src/i18n';
import { setLang } from '../../src/i18n/locale';
import { voiceCopy } from '../../src/i18n/voice';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';
import { checkLocalSpeech } from '../../src/services/speech/localStatus';

function fakeVoice(initial: Partial<VoiceCaptureState> = {}): VoiceCapture & { set: (patch: Partial<VoiceCaptureState>) => void } {
  let state: VoiceCaptureState = {
    availability: 'available',
    recording: null,
    listening: null,
    visit: null,
    failures: 0,
    recoveredText: null,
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
    speak: vi.fn(async () => undefined),
    clearRecovered: vi.fn(),
    set(patch) {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    },
  };
}

function recording(patch: Partial<RecordingSnapshot> = {}): RecordingSnapshot {
  return {
    recordingId: 'rec-1',
    status: 'listening',
    finalText: '',
    interimText: '',
    soundDetected: null,
    elapsedMs: 0,
    runCount: 1,
    endReason: null,
    error: null,
    ...patch,
  };
}

function stubLocalCapture() {
  vi.stubGlobal('MediaRecorder', function MockRecorder() { /* supported */ });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn() },
  });
}

const capabilities: SpeechCapabilities = {
  recognition: 'local',
  recognitionSupported: true,
  synthesisSupported: false,
  hindiVoiceAvailable: false,
};

afterEach(async () => {
  cleanup();
  setLang('hi');
  if (typeof MediaRecorder === 'function') {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
    await checkLocalSpeech();
  }
  if ('mediaDevices' in navigator) {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MicControl local stopping UX', () => {
  const visitContext: ListeningContext = { kind: 'visit_summary' };

  it('displays live elapsed time and localProcessing while stopping for local provider with Cancel enabled', async () => {
    const user = userEvent.setup();
    const voice = fakeVoice({
      listening: visitContext,
      recording: recording({ status: 'stopping', provider: 'local', elapsedMs: 12_000 }),
    });
    render(<MicControl voice={voice} context={visitContext} label={voiceCopy.labels.start} />);

    expect(screen.getByText('0:12')).toBeVisible();
    expect(screen.getByTestId('mic-transcript')).toHaveTextContent(voiceCopy.localProcessing);

    act(() => {
      voice.set({ recording: recording({ status: 'stopping', provider: 'local', elapsedMs: 17_000 }) });
    });
    expect(screen.getByText('0:17')).toBeVisible();

    const cancelButton = screen.getByRole('button', { name: voiceCopy.cancel });
    expect(cancelButton).toBeEnabled();
    await user.click(cancelButton);
    expect(voice.cancel).toHaveBeenCalledTimes(1);
  });

  it('keeps standard listening placeholder during stopping for non-local provider and supports English copy', () => {
    setLang('en');
    const voice = fakeVoice({
      listening: visitContext,
      recording: recording({ status: 'stopping', provider: 'browser', elapsedMs: 4_000 }),
    });
    const { rerender } = render(<MicControl voice={voice} context={visitContext} label={voiceCopy.labels.start} />);
    expect(screen.getByTestId('mic-transcript')).toHaveTextContent('Listening…');

    act(() => {
      voice.set({ recording: recording({ status: 'stopping', provider: 'local', elapsedMs: 9_000 }) });
    });
    rerender(<MicControl voice={voice} context={visitContext} label={voiceCopy.labels.start} />);
    expect(screen.getByText('0:09')).toBeVisible();
    expect(screen.getByTestId('mic-transcript')).toHaveTextContent('Local Hindi model is transcribing…');
  });
});

describe('Settings speech diagnostics', () => {
  it('shows active local model when ready and re-probes /api/speech/status on recheck click', async () => {
    const user = userEvent.setup();
    stubLocalCapture();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      available: true,
      state: 'ready',
      model: 'hindi-small-ct2',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Settings
        simulatedOffline={false}
        onToggleOffline={vi.fn()}
        capabilities={capabilities}
        consent="granted"
        onRevoke={vi.fn()}
        onAnm={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    const modelLine = await screen.findByTestId('speech-local-model');
    expect(modelLine).toHaveTextContent('मॉडल: hindi-small-ct2');

    const callsBefore = fetchMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name: hi.speechRecheck }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore);
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/speech/status',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('shows loading message when localSpeech state is loading and switches copy in English', async () => {
    stubLocalCapture();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      available: false,
      state: 'loading',
      model: '',
    }), { status: 200 })));

    render(
      <Settings
        simulatedOffline={false}
        onToggleOffline={vi.fn()}
        capabilities={capabilities}
        consent="granted"
        onRevoke={vi.fn()}
        onAnm={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    expect(await screen.findByText('स्थानीय मॉडल लोड हो रहा है…')).toBeVisible();
    expect(screen.queryByTestId('speech-local-model')).not.toBeInTheDocument();

    act(() => {
      setLang('en');
    });
    expect(screen.getByText('Loading local model…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Recheck local speech' })).toBeVisible();
  });
});
