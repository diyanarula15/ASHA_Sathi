// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceAssistant } from '../../src/features/assistant/VoiceAssistant';
import type { VoiceCapture } from '../../src/features/voice/contracts';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { p0Copy } from '../../src/i18n/p0';
import { resetAudioSessionStateForTests } from '../../src/services/speech/audioSession';
import { createLocalRecognizer } from '../../src/services/speech/localRecognizer';
import {
  createBrowserSpeechSynthesis,
  SpeechSynthesisFailure,
  type BrowserSynthesisLike,
} from '../../src/services/speech/synthesis';

class MockUtterance {
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  volume = 1;
  rate = 1;
  pitch = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

function makeFakeBrowserSynth(options: {
  voices?: SpeechSynthesisVoice[];
  paused?: boolean;
  speaking?: boolean;
  pending?: boolean;
  autoStartAndEnd?: boolean;
} = {}) {
  const spoken: MockUtterance[] = [];
  const state = {
    speaking: options.speaking ?? false,
    pending: options.pending ?? false,
    paused: options.paused ?? false,
  };
  const cancel = vi.fn(() => {
    state.speaking = false;
    state.pending = false;
  });
  const resume = vi.fn(() => {
    state.paused = false;
  });
  const speak = vi.fn((utt: SpeechSynthesisUtterance) => {
    const mock = utt as unknown as MockUtterance;
    spoken.push(mock);
    if (options.autoStartAndEnd !== false) {
      state.speaking = true;
      mock.onstart?.();
      state.speaking = false;
      mock.onend?.();
    }
  });
  const synth: BrowserSynthesisLike = {
    getVoices: () => options.voices ?? [],
    speak,
    cancel,
    resume,
    get speaking() { return state.speaking; },
    get pending() { return state.pending; },
    get paused() { return state.paused; },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  return { synth, spoken, cancel, resume, speak, state };
}

describe('iOS Safari & iOS Chrome speech synthesis and audio session reliability', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetAudioSessionStateForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetAudioSessionStateForTests();
  });

  it('speaks synchronously with lang="hi-IN" even when iOS getVoices() is empty or omits Hindi', async () => {
    const emptyEnv = makeFakeBrowserSynth({ voices: [] });
    const provider = createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: emptyEnv.synth,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
    });

    await provider.speak({ sessionId: 's1', language: 'hi-IN', text: 'आज दो मुलाक़ातें बाकी हैं।' });

    expect(emptyEnv.spoken).toHaveLength(1);
    expect(emptyEnv.spoken[0]!.lang).toBe('hi-IN');
    expect(emptyEnv.spoken[0]!.voice).toBeNull();
    expect(emptyEnv.spoken[0]!.volume).toBe(1);
    // Must not issue a spurious cancel() when idle (WebKit cancel-swallows-speak bug).
    expect(emptyEnv.cancel).not.toHaveBeenCalled();

    const enOnlyEnv = makeFakeBrowserSynth({
      voices: [{ voiceURI: 'samantha', name: 'Samantha', lang: 'en-US', localService: true, default: true } as SpeechSynthesisVoice],
    });
    const provider2 = createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: enOnlyEnv.synth,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
    });
    await provider2.speak({ sessionId: 's2', language: 'hi-IN', text: 'मीना देवी, घर 4।' });
    expect(enOnlyEnv.spoken).toHaveLength(1);
    expect(enOnlyEnv.spoken[0]!.lang).toBe('hi-IN');
    expect(enOnlyEnv.spoken[0]!.voice).toBeNull();
  });

  it('prefers an explicit hi-IN voice when getVoices() exposes one (desktop Safari / Chrome)', async () => {
    const lekha = { voiceURI: 'lekha', name: 'Lekha', lang: 'hi-IN', localService: true, default: false } as SpeechSynthesisVoice;
    const env = makeFakeBrowserSynth({ voices: [lekha] });
    const provider = createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: env.synth,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
    });

    await provider.speak({ sessionId: 's3', language: 'hi-IN', text: 'नमस्ते।' });
    expect(env.spoken[0]!.voice).toBe(lekha);
    expect(env.spoken[0]!.lang).toBe('hi-IN');
  });

  it('resumes a paused browser speech queue before speaking', async () => {
    const env = makeFakeBrowserSynth({ voices: [], paused: true });
    const provider = createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: env.synth,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
    });

    await provider.speak({ sessionId: 's4', language: 'hi-IN', text: 'कमांड पूरा हुआ।' });
    expect(env.resume).toHaveBeenCalledTimes(1);
    expect(env.spoken).toHaveLength(1);
  });

  it('primes speechSynthesis silently via unlock() when enabled and never interrupts active speech', () => {
    const env = makeFakeBrowserSynth({ voices: [], autoStartAndEnd: false });
    const provider = createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: env.synth,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
      autoUnlock: true,
    });

    provider.unlock?.();
    expect(env.spoken).toHaveLength(1);
    expect(env.spoken[0]!.text).toBe(' ');
    expect(env.spoken[0]!.volume).toBe(0);
    expect(env.spoken[0]!.lang).toBe('hi-IN');

    // Second unlock while already unlocked (non-iOS UA) is idempotent.
    provider.unlock?.();
    expect(env.spoken).toHaveLength(1);
  });

  it('fails fast via start watchdog if browser silently drops playback without starting', async () => {
    const env = makeFakeBrowserSynth({ voices: [], autoStartAndEnd: false, speaking: false, pending: false });
    const provider = createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: env.synth,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
      startWatchdogMs: 1200,
    });

    const promise = provider.speak({ sessionId: 's5', language: 'hi-IN', text: 'परीक्षण।' });
    const caught = promise.catch((err) => err);
    await vi.advanceTimersByTimeAsync(1200);
    const err = await caught;
    expect(err).toBeInstanceOf(SpeechSynthesisFailure);
    expect((err as SpeechSynthesisFailure).code).toBe('PLAYBACK_FAILED');
  });

  it('restores navigator.audioSession to playback immediately when local mic capture stops (before upload returns)', async () => {
    const sessionTypeHistory: string[] = [];
    let currentType = 'auto';
    const origAudioSession = Object.getOwnPropertyDescriptor(navigator, 'audioSession');
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      value: {
        get type() { return currentType; },
        set type(next: string) { currentType = next; sessionTypeHistory.push(next); },
      },
    });

    let resolveUpload!: (text: string) => void;
    const upload = vi.fn(() => new Promise<string>((resolve) => { resolveUpload = resolve; }));

    let activeRecorder: {
      state: string;
      mimeType: string;
      onstart: (() => void) | null;
      ondataavailable: ((e: { data: Blob }) => void) | null;
      onstop: (() => void) | null;
      onerror: (() => void) | null;
      start: () => void;
      stop: () => void;
    } | null = null;

    const recognizer = createLocalRecognizer({
      monitor: false,
      upload,
      recorder: () => {
        activeRecorder = {
          state: 'inactive',
          mimeType: 'audio/mp4',
          onstart: null,
          ondataavailable: null,
          onstop: null,
          onerror: null,
          start() {
            this.state = 'recording';
            this.onstart?.();
          },
          stop() {
            this.state = 'inactive';
            this.ondataavailable?.({ data: new Blob(['abc'], { type: 'audio/mp4' }) });
            this.onstop?.();
          },
        };
        return activeRecorder as unknown as MediaRecorder;
      },
    });

    try {
      const stopTrack = vi.fn();
      const snapshots: string[] = [];
      const started = recognizer.startWithStream!(
        { recordingId: 'r1', isOnline: () => true, context: 'assistant' },
        (snap) => snapshots.push(snap.status),
        { getTracks: () => [{ stop: stopTrack }] },
      );
      expect(started).toBe(true);
      expect(sessionTypeHistory).toEqual(['play-and-record']);

      // Stopping capture must stop tracks and switch audioSession back to playback BEFORE upload resolves.
      recognizer.stop();
      expect(stopTrack).toHaveBeenCalledTimes(1);
      expect(sessionTypeHistory).toEqual(['play-and-record', 'playback']);
      expect(upload).toHaveBeenCalledTimes(1);

      resolveUpload('आज का सारांश बताओ');
      await Promise.resolve();
      await Promise.resolve();
      expect(snapshots.at(-1)).toBe('completed');
    } finally {
      if (origAudioSession) Object.defineProperty(navigator, 'audioSession', origAudioSession);
      else delete (navigator as unknown as Record<string, unknown>).audioSession;
    }
  });

  it('VoiceAssistant calls unlockSpeech on open and surfaces a tap-to-replay hint if mobile playback fails', async () => {
    const unlockSpeech = vi.fn();
    const speak = vi.fn()
      .mockRejectedValueOnce(new SpeechSynthesisFailure('PLAYBACK_FAILED'))
      .mockResolvedValueOnce(undefined);

    const voiceState = {
      availability: 'available' as const,
      recording: null,
      listening: null,
      visit: null,
      failures: 0,
      recoveredText: null,
    };
    const voice: VoiceCapture = {
      getState: () => voiceState,
      subscribe: () => () => undefined,
      start: () => false,
      stop: () => undefined,
      cancel: () => undefined,
      startAssistant: () => false,
      stopAssistant: () => undefined,
      cancelAssistant: () => undefined,
      isBusy: () => false,
      speak,
      unlockSpeech,
      clearRecovered: () => undefined,
    };

    const onOpen = vi.fn();
    const baseProps = {
      open: false,
      onOpen,
      onClose: vi.fn(),
      voice,
      voiceConsent: 'granted' as const,
      onGrantConsent: vi.fn(),
      beneficiaries: createBeneficiaries(fixedClock),
      savedVisits: [],
      snapshot: null,
      today: '2026-11-30',
      activeClaimMonth: '2026-11',
      inVisit: false,
      canRequestReview: false,
      sessionGeneration: 1,
      currentRoute: 'today',
      onNavigate: vi.fn(),
      onSelectPatient: vi.fn(),
      onOpenVisitDetail: vi.fn(),
      onOpenReview: vi.fn(),
    };

    const { rerender } = render(createElement(VoiceAssistant, baseProps));
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    expect(unlockSpeech).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(createElement(VoiceAssistant, { ...baseProps, open: true }));
    fireEvent.click(screen.getByRole('button', { name: 'आज का सारांश बताओ' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(speak).toHaveBeenCalledTimes(1);
    expect(screen.getByText(p0Copy.assistant.playbackTapHint)).toBeInTheDocument();

    // Tapping Replay retries synchronously inside the user tap and clears the hint on success.
    fireEvent.click(screen.getByRole('button', { name: 'दोबारा सुनें' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(speak).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(p0Copy.assistant.playbackTapHint)).not.toBeInTheDocument();
  });
});
