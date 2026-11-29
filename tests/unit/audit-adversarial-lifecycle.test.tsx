import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { Root } from '../../src/app/Root';
import { signIn, signOut } from '../../src/app/profile';
import { setTheme } from '../../src/app/theme';
import { setLang } from '../../src/i18n/locale';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { MicControl } from '../../src/features/voice/MicControl';
import { VocabularyManager } from '../../src/features/vocabulary/VocabularyManager';
import { ConfirmationScreen } from '../../src/features/confirmation/ConfirmationScreen';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { detectSpeechCapabilities } from '../../src/services/speech/capabilities';
import { createLocalRecognizer } from '../../src/services/speech/localRecognizer';
import { checkLocalSpeech, getLocalSpeechStatus } from '../../src/services/speech/localStatus';
import { createPreferredRecognizer } from '../../src/services/speech/preferredRecognizer';
import {
  createBrowserRecognizer,
  type BrowserRecognitionErrorEventLike,
  type BrowserRecognitionEventLike,
  type BrowserRecognitionLike,
} from '../../src/services/speech/recognition';
import { createBrowserSpeechSynthesis } from '../../src/services/speech/synthesis';

if (typeof globalThis.PointerEvent === 'undefined') {
  class JsdomPointerEvent extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  }
  (globalThis as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent =
    JsdomPointerEvent as unknown as typeof PointerEvent;
}

type TrackedTrack = { stop: () => void; stopped: boolean };
type TrackedStream = { id: number; tracks: TrackedTrack[]; getTracks: () => TrackedTrack[] };

class MockSpeechRecognition implements BrowserRecognitionLike {
  static instances: MockSpeechRecognition[] = [];
  lang = '';
  interimResults = false;
  continuous = false;
  maxAlternatives = 1;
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
  started = false;
  stopped = false;
  aborted = false;
  onStartHook?: (instance: MockSpeechRecognition) => void;

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }
  start(): void {
    this.started = true;
    this.onStartHook?.(this);
  }
  stop(): void {
    this.stopped = true;
  }
  abort(): void {
    this.aborted = true;
  }
}

class MockMediaRecorder {
  static instances: MockMediaRecorder[] = [];
  static throwStopWhenInactive = true;
  static isTypeSupported = () => true;
  mimeType = 'audio/webm';
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstart: (() => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  startCalled = false;
  stopCalled = false;
  autoEmitStart = true;

  constructor(public readonly stream: MediaStream) {
    MockMediaRecorder.instances.push(this);
  }
  start(): void {
    this.startCalled = true;
    if (this.autoEmitStart) {
      this.state = 'recording';
      this.onstart?.();
    }
  }
  stop(): void {
    this.stopCalled = true;
    if (this.state === 'inactive' && MockMediaRecorder.throwStopWhenInactive) {
      throw Object.assign(new Error('InvalidStateError'), { name: 'InvalidStateError' });
    }
    this.state = 'inactive';
    this.onstop?.();
  }
}

function makeRecognitionEvent(
  items: Array<{ transcript: string; isFinal: boolean; alternatives?: string[] }>,
  resultIndex = 0,
): BrowserRecognitionEventLike {
  const results = items.map((item) => {
    const alts = (item.alternatives ?? [item.transcript]).map((transcript) => ({ transcript }));
    return Object.assign(alts, { isFinal: item.isFinal });
  });
  return { resultIndex, results };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const origMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const origSpeechRecognition = Object.getOwnPropertyDescriptor(window, 'SpeechRecognition');
const origWebkitSpeechRecognition = Object.getOwnPropertyDescriptor(window, 'webkitSpeechRecognition');
const origMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
const origFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
const origSpeechSynthesis = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
const origUtterance = Object.getOwnPropertyDescriptor(window, 'SpeechSynthesisUtterance');

let createdStreams: TrackedStream[] = [];
let nextStreamId = 1;
let onlineFlag = true;
let speechStatusPayload: Record<string, unknown> = { available: false, state: 'unavailable', model: '' };

function createTrackedStream(): TrackedStream {
  const track: TrackedTrack = {
    stopped: false,
    stop: vi.fn(() => {
      track.stopped = true;
    }),
  };
  const stream: TrackedStream = {
    id: nextStreamId++,
    tracks: [track],
    getTracks: () => stream.tracks,
  };
  createdStreams.push(stream);
  return stream;
}

function assertAllTracksStopped() {
  for (const s of createdStreams) {
    for (const t of s.tracks) {
      expect(t.stopped, `Orphaned unreleased MediaStream track on stream #${s.id}`).toBe(true);
    }
  }
}

function makeMockSynthesis() {
  let speaking = false;
  let voicesChanged: (() => void) | null = null;
  const speakLog: string[] = [];
  const synthesis = {
    getVoices: () => [{ voiceURI: 'hi', name: 'Hindi', lang: 'hi-IN', localService: true, default: true } as SpeechSynthesisVoice],
    speak: vi.fn((utt: SpeechSynthesisUtterance) => {
      speaking = true;
      speakLog.push(utt.text);
    }),
    cancel: vi.fn(() => {
      speaking = false;
    }),
    addEventListener: (_: string, cb: () => void) => {
      voicesChanged = cb;
    },
    removeEventListener: (_: string, cb: () => void) => {
      if (voicesChanged === cb) voicesChanged = null;
    },
  };
  class MockUtterance {
    lang = '';
    voice: SpeechSynthesisVoice | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public text: string) {}
  }
  return {
    provider: createBrowserSpeechSynthesis({
      environment: {
        speechSynthesis: synthesis as unknown as Pick<
          SpeechSynthesis,
          'cancel' | 'getVoices' | 'speak' | 'addEventListener' | 'removeEventListener'
        >,
        SpeechSynthesisUtterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      },
    }),
    isSpeaking: () => speaking,
    speakLog,
    rawSynthesis: synthesis,
  };
}

describe('Section 9 Adversarial Voice & Async Lifecycle Races', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    createdStreams = [];
    nextStreamId = 1;
    onlineFlag = true;
    speechStatusPayload = { available: false, state: 'unavailable', model: '' };
    MockSpeechRecognition.instances = [];
    MockMediaRecorder.instances = [];
    MockMediaRecorder.throwStopWhenInactive = true;

    localStorage.clear();
    setLang('hi');
    setTheme('light');
    signOut();

    Object.defineProperty(Navigator.prototype, 'onLine', {
      configurable: true,
      get: () => onlineFlag,
    });
    Object.defineProperty(window, 'SpeechRecognition', {
      configurable: true,
      writable: true,
      value: MockSpeechRecognition,
    });
    Object.defineProperty(window, 'webkitSpeechRecognition', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    Object.defineProperty(globalThis, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: MockMediaRecorder,
    });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/speech/status')) {
          return new Response(JSON.stringify(speechStatusPayload), {
            status: speechStatusPayload.available ? 200 : 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ text: 'BP 120 by 80, saat mahine, ek hafte baad' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    });
  });

  afterEach(async () => {
    cleanup();
    await checkLocalSpeech().catch(() => undefined);
    vi.useRealTimers();
    if (origMediaDevices) Object.defineProperty(navigator, 'mediaDevices', origMediaDevices);
    else delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    if (origSpeechRecognition) Object.defineProperty(window, 'SpeechRecognition', origSpeechRecognition);
    else delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    if (origWebkitSpeechRecognition) Object.defineProperty(window, 'webkitSpeechRecognition', origWebkitSpeechRecognition);
    else delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    if (origMediaRecorder) Object.defineProperty(globalThis, 'MediaRecorder', origMediaRecorder);
    else delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder;
    if (origFetch) Object.defineProperty(globalThis, 'fetch', origFetch);
    if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
    if (origSpeechSynthesis) Object.defineProperty(window, 'speechSynthesis', origSpeechSynthesis);
    if (origUtterance) Object.defineProperty(window, 'SpeechSynthesisUtterance', origUtterance);
    signOut();
    setLang('hi');
    setTheme('light');
    localStorage.clear();
  });

  it('A1: rapidly tapping mic repeatedly (start/cancel/start/stop/start) with out-of-order getUserMedia leaves zero orphaned sessions or leaked tracks', async () => {
    const p1 = deferred<TrackedStream>();
    const p2 = deferred<TrackedStream>();
    const p3 = deferred<TrackedStream>();
    const reqQueue = [p1.promise, p2.promise, p3.promise];
    const requestMicrophone = vi.fn(() => reqQueue.shift() ?? Promise.resolve(createTrackedStream()));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: requestMicrophone },
    });

    const beneficiaries = createBeneficiaries(fixedClock);
    const controller = createVisitController({ clock: fixedClock });
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => onlineFlag,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone,
    });

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(voice.start({ kind: 'visit_summary' })).toBe(false);
    voice.cancel();
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    voice.stop();
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);

    const s3 = createTrackedStream();
    const s1 = createTrackedStream();
    const s2 = createTrackedStream();
    p3.resolve(s3);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    p1.resolve(s1);
    p2.resolve(s2);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(s1.tracks[0]!.stopped).toBe(true);
    expect(s2.tracks[0]!.stopped).toBe(true);
    expect(s3.tracks[0]!.stopped).toBe(true);
    expect(MockSpeechRecognition.instances).toHaveLength(1);
    expect(voice.getState().recording?.status).toBe('connecting');

    const rec = MockSpeechRecognition.instances[0]!;
    rec.onaudiostart?.();
    rec.onresult?.(makeRecognitionEvent([{ transcript: 'BP 120 by 80', isFinal: true }]));
    voice.stop();
    rec.onend?.();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(controller.getSnapshot().phase).toBe('extracted');
    assertAllTracksStopped();
  });

  it('A2: rapid MicControl pointer taps and keyboard click sequences in App never leave stuck indicators', async () => {
    const perm = deferred<TrackedStream>();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: vi.fn(() => perm.promise) },
    });
    const repo = createLocalVisitRepository({ clock: fixedClock });
    const synth = makeMockSynthesis();
    render(<App repository={repo} synthesis={synth.provider} />);
    await act(async () => { await Promise.resolve(); });

    fireEvent.click(screen.getByText(/रमेश/));
    fireEvent.click(screen.getByRole('button', { name: 'अनुमति दें' }));

    const btn = document.querySelector('.mic-control-button')!;
    // Rapid keyboard/click start -> cancel -> start
    fireEvent.click(btn);
    expect(document.querySelector('.mic-control')?.getAttribute('data-state')).toBe('connecting');
    fireEvent.click(document.querySelector('.mic-control-button--stop')!);
    expect(['idle', 'cancelled']).toContain(document.querySelector('.mic-control')?.getAttribute('data-state'));
    fireEvent.click(document.querySelector('.mic-control-button')!);
    expect(document.querySelector('.mic-control')?.getAttribute('data-state')).toBe('connecting');

    perm.resolve(createTrackedStream());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assertAllTracksStopped();
  });

  it('B1: releasing press-and-hold while permission (getUserMedia) is pending cancels cleanly and stops late stream', async () => {
    const perm = deferred<TrackedStream>();
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone: () => perm.promise,
    });

    const { container } = render(
      <MicControl voice={voice} context={{ kind: 'visit_summary' }} label="बोलना शुरू करें" />,
    );
    fireEvent.pointerDown(container.querySelector('.mic-control-button')!, { button: 0, clientY: 300, pointerId: 1 });
    expect(voice.getState().recording?.status).toBe('connecting');

    await act(async () => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(container.querySelector('.mic-control-stage')!, { button: 0, clientY: 300, pointerId: 1 });
    expect(voice.getState().recording?.status).toBe('cancelled');
    expect(voice.getState().failures).toBe(0);

    perm.resolve(createTrackedStream());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assertAllTracksStopped();
    expect(voice.getState().availability).toBe('available');
  });

  it('B2 [DEFECT PROBE]: releasing press-and-hold on localRecognizer while MediaRecorder is still inactive (connecting) must NOT brick mic', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const controller = createVisitController({ clock: fixedClock });
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const localRec = createLocalRecognizer({
      recorder: (stream) => {
        const mr = new MockMediaRecorder(stream as unknown as MediaStream);
        mr.autoEmitStart = false; // MediaRecorder hasn't started yet -> state === 'inactive'
        return mr as unknown as MediaRecorder;
      },
      monitor: false,
    });
    const wrapped = {
      ...localRec,
      start: (opts: Parameters<typeof localRec.start>[0], up: Parameters<typeof localRec.start>[1]) =>
        localRec.startWithStream!(opts, up, createTrackedStream()),
    };
    const voice = createVoiceCapture({
      recognizer: wrapped,
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'local',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    const { container } = render(
      <MicControl voice={voice} context={{ kind: 'visit_summary' }} label="बोलना शुरू करें" />,
    );
    fireEvent.pointerDown(container.querySelector('.mic-control-button')!, { button: 0, clientY: 300, pointerId: 1 });
    await act(async () => { await Promise.resolve(); });
    expect(voice.getState().recording?.status).toBe('connecting');

    await act(async () => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(container.querySelector('.mic-control-stage')!, { button: 0, clientY: 300, pointerId: 1 });
    await act(async () => { await Promise.resolve(); });

    assertAllTracksStopped();
    expect(voice.getState().availability).toBe('available');
    expect(voice.getState().failures).toBe(0);
    expect(voice.isBusy?.()).toBe(false);
  });

  it('B3 [DEFECT PROBE]: releasing press-and-hold on browserRecognizer while connecting (before onaudiostart) must NOT increment failure count', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const controller = createVisitController({ clock: fixedClock });
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    const { container } = render(
      <MicControl voice={voice} context={{ kind: 'visit_summary' }} label="बोलना शुरू करें" />,
    );
    fireEvent.pointerDown(container.querySelector('.mic-control-button')!, { button: 0, clientY: 300, pointerId: 1 });
    expect(voice.getState().recording?.status).toBe('connecting');
    await act(async () => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(container.querySelector('.mic-control-stage')!, { button: 0, clientY: 300, pointerId: 1 });
    await act(async () => { MockSpeechRecognition.instances[0]!.onend?.(); });

    expect(voice.getState().availability).toBe('available');
    expect(voice.getState().failures).toBe(0);
  });

  it('C1/C2: holding during getUserMedia rejection and 15s timeout clears hold UI, stops late stream, and recovers', async () => {
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();

    const hangingPerm = deferred<TrackedStream>();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone: () => hangingPerm.promise,
    });

    const { container } = render(
      <MicControl voice={voice} context={{ kind: 'visit_summary' }} label="बोलना शुरू करें" />,
    );
    fireEvent.pointerDown(container.querySelector('.mic-control-button')!, { button: 0, clientY: 300, pointerId: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
    fireEvent.pointerUp(container.querySelector('.mic-control-stage')!, { button: 0, clientY: 300, pointerId: 1 });

    expect(voice.getState().recording?.status).toBe('error');
    expect(voice.getState().recording?.error?.code).toBe('connection-timeout');
    expect(container.querySelector('.mic-control-button--held')).toBeNull();
    expect(voice.getState().availability).toBe('available');

    hangingPerm.resolve(createTrackedStream());
    await act(async () => { await Promise.resolve(); });
    assertAllTracksStopped();
  });

  it('C3 [DEFECT PROBE]: VoiceAssistant / VocabularyManager startAssistant must time out if getUserMedia hangs', async () => {
    const controller = createVisitController({ clock: fixedClock });
    const synth = makeMockSynthesis();
    const assistantHang = deferred<TrackedStream>();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone: () => assistantHang.promise,
    });
    const updates: string[] = [];
    expect(voice.startAssistant!({
      consentGranted: true,
      onUpdate: (snap) => updates.push(snap.status),
      onFinal: vi.fn(),
    })).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(voice.isBusy?.()).toBe(false);
    expect(updates.at(-1)).toBe('error');
  });

  it('D1/D2/D3/D4: slide-to-lock then immediately Language / Theme / Back / Discard / SignOut', async () => {
    signIn({ name: 'सरला यादव', ashaId: '482107' });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: vi.fn(async () => createTrackedStream()) },
    });
    const synth = makeMockSynthesis();
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: synth.rawSynthesis });

    render(<Root />);
    await act(async () => { await Promise.resolve(); });

    fireEvent.click(screen.getByText(/रमेश/));
    fireEvent.click(screen.getByRole('button', { name: 'अनुमति दें' }));

    const stage = document.querySelector('.mic-control-stage')!;
    const micBtn = document.querySelector('.mic-control-button')!;
    fireEvent.pointerDown(micBtn, { button: 0, clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientY: 310, pointerId: 1 });
    fireEvent.pointerUp(stage, { button: 0, clientY: 310, pointerId: 1 });

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const rec1 = MockSpeechRecognition.instances[0]!;
    await act(async () => {
      rec1.onaudiostart?.();
      rec1.onspeechstart?.();
    });
    expect(document.querySelector('.mic-control')?.getAttribute('data-state')).toBe('listening');

    // Language & Theme switch while locked listening is active
    fireEvent.click(screen.getByRole('button', { name: /English में देखें/ }));
    expect(document.documentElement.lang).toBe('en');
    expect(document.querySelector('.mic-control')?.getAttribute('data-state')).toBe('listening');
    fireEvent.click(screen.getByRole('button', { name: /dark mode/i }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.querySelector('.mic-control')?.getAttribute('data-state')).toBe('listening');

    // Back while locked listening is active -> must abort and ignore late result
    fireEvent.click(screen.getByRole('button', { name: /Back/i }));
    expect(rec1.aborted).toBe(true);
    expect(rec1.onresult).toBeNull();
    rec1.onresult?.(makeRecognitionEvent([{ transcript: 'BP 200 by 120', isFinal: true }]));
    assertAllTracksStopped();

    // Resume draft, slide to lock, Discard -> confirm
    fireEvent.click(screen.getByText(/Continue unfinished visit/i));
    fireEvent.pointerDown(document.querySelector('.mic-control-button')!, { button: 0, clientY: 400, pointerId: 2 });
    fireEvent.pointerMove(document.querySelector('.mic-control-stage')!, { clientY: 310, pointerId: 2 });
    fireEvent.pointerUp(document.querySelector('.mic-control-stage')!, { button: 0, clientY: 310, pointerId: 2 });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const rec2 = MockSpeechRecognition.instances[1]!;
    await act(async () => { rec2.onaudiostart?.(); });
    fireEvent.click(screen.getByRole('button', { name: /Discard draft/i }));
    expect(rec2.aborted).toBe(true);
    fireEvent.click(document.querySelector('.draft-dialog .button--danger')!);
    assertAllTracksStopped();

    // Settings -> Vocabulary dictation -> Sign out mid-recording
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: /Teach word/i }));
    fireEvent.click(screen.getByRole('button', { name: /Speak word/i }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const rec3 = MockSpeechRecognition.instances[2]!;
    await act(async () => { rec3.onaudiostart?.(); });
    fireEvent.click(screen.getByRole('button', { name: /Sign out/i }));
    expect(rec3.aborted).toBe(true);
    expect(screen.getByRole('button', { name: /Continue/i })).toBeInTheDocument();
    assertAllTracksStopped();
  });

  it('E1/F1/F2: cancelling during stopping/transcription, starting another recording while pending, and dropping late upload', async () => {
    const upload1 = deferred<string>();
    const upload2 = deferred<string>();
    const uploads = [upload1, upload2];
    const signals: AbortSignal[] = [];

    const localRec = createLocalRecognizer({
      recorder: (stream) => new MockMediaRecorder(stream as unknown as MediaStream) as unknown as MediaRecorder,
      upload: (_audio, signal) => {
        signals.push(signal);
        return (uploads.shift() ?? deferred<string>()).promise;
      },
      monitor: false,
    });
    const recognizer = {
      ...localRec,
      start: (opts: Parameters<typeof localRec.start>[0], up: Parameters<typeof localRec.start>[1]) =>
        localRec.startWithStream!(opts, up, createTrackedStream()),
    };
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer,
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'local',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    MockMediaRecorder.instances[0]!.ondataavailable?.({ data: new Blob(['audio-1'], { type: 'audio/webm' }) });
    voice.stop();
    await act(async () => { await Promise.resolve(); });

    expect(voice.getState().recording?.status).toBe('stopping');
    assertAllTracksStopped();

    expect(voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(voice.startAssistant!({ consentGranted: true, onFinal: vi.fn() })).toBe(false);
    expect(MockMediaRecorder.instances).toHaveLength(1);

    voice.cancel();
    expect(signals[0]!.aborted).toBe(true);
    expect(voice.getState().recording?.status).toBe('cancelled');
    expect(controller.getSnapshot().phase).toBe('ready');

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    MockMediaRecorder.instances[1]!.ondataavailable?.({ data: new Blob(['audio-2'], { type: 'audio/webm' }) });
    voice.stop();
    await act(async () => { await Promise.resolve(); });

    upload1.resolve('BP 190 by 120, saat mahine');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(controller.getSnapshot().phase).toBe('ready');

    upload2.resolve('BP 120 by 80, saat mahine, ek hafte baad');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(controller.getSnapshot().phase).toBe('extracted');
    expect(controller.getSnapshot().engine?.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    assertAllTracksStopped();
  });

  it('G1/G2: switching beneficiaries while recognition or permission is active drops stale transcripts completely', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const p01 = beneficiaries.find((b) => b.id === 'P01')!;
    const p05 = beneficiaries.find((b) => b.id === 'P05')!;
    const controller = createVisitController({ clock: fixedClock });
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone: async () => createTrackedStream(),
    });

    controller.start(p01, 'granted');
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const recP01 = MockSpeechRecognition.instances[0]!;
    recP01.onaudiostart?.();
    recP01.onresult?.(makeRecognitionEvent([{ transcript: 'BP 170 by 110', isFinal: false }]));

    controller.discard();
    controller.start(p05, 'granted');

    recP01.onresult?.(makeRecognitionEvent([{ transcript: 'BP 170 by 110, saat mahine', isFinal: true }]));
    recP01.onend?.();
    await act(async () => { await Promise.resolve(); });

    expect(controller.getSnapshot().beneficiary?.id).toBe('P05');
    expect(controller.getSnapshot().phase).toBe('ready');
    expect(controller.getSnapshot().transcriptInput).toBe('');
    expect(controller.getSnapshot().engine?.visit.bp.value).toBeNull();
    expect(voice.getState().recoveredText).toBeNull();
    voice.cancel();
    assertAllTracksStopped();
  });

  it('H1/H4: visibility hidden during async inference cancels and restores phase; reload recovers draft with mic off', async () => {
    const slowParse = deferred<ReturnType<typeof import('../../src/domain/parser/parseVisit').parseVisit>>();
    const parser = { full: vi.fn(() => slowParse.promise), targeted: vi.fn() };
    const repo = createLocalVisitRepository({ clock: fixedClock });
    const controller = createVisitController({ clock: fixedClock, persistence: repo, parser: parser as never });
    const synth = makeMockSynthesis();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      writable: true,
      value: { getUserMedia: vi.fn(async () => createTrackedStream()) },
    });

    const { unmount } = render(<App repository={repo} controller={controller} synthesis={synth.provider} />);
    fireEvent.click(screen.getByText(/रमेश/));
    fireEvent.click(screen.getByRole('button', { name: 'अनुमति दें' }));

    fireEvent.change(screen.getByLabelText(/मुलाक़ात का विवरण लिखें/), { target: { value: 'BP 130 by 90' } });
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी तैयार करें' }));
    expect(controller.getSnapshot().phase).toBe('processing');

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    fireEvent(document, new Event('visibilitychange'));
    expect(controller.getSnapshot().phase).toBe('ready');

    const { parseVisit } = await import('../../src/domain/parser/parseVisit');
    slowParse.resolve(parseVisit('BP 130 by 90', { draft: controller.getSnapshot().engine!.visit, source: 'typed' }));
    await act(async () => { await Promise.resolve(); });
    expect(controller.getSnapshot().phase).toBe('ready');

    unmount();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    const repo2 = createLocalVisitRepository({ clock: fixedClock });
    render(<App repository={repo2} synthesis={synth.provider} />);
    expect(screen.getByText(/अधूरी मुलाक़ात जारी रखें/)).toBeInTheDocument();
    expect(MockSpeechRecognition.instances).toHaveLength(0);
    assertAllTracksStopped();
  });

  it('I1: going offline and reconnecting mid-recording on browser STT preserves recovery text without auto-submitting', async () => {
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => onlineFlag,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone: async () => createTrackedStream(),
    });

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const rec = MockSpeechRecognition.instances[0]!;
    rec.onaudiostart?.();
    rec.onresult?.(makeRecognitionEvent([{ transcript: 'saat mahine', isFinal: true }]));
    rec.onresult?.(makeRecognitionEvent([{ transcript: 'BP 130', isFinal: false }], 1));

    onlineFlag = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(voice.getState().availability).toBe('offline');
    expect(voice.getState().recording?.status).toBe('error');
    expect(voice.getState().recording?.error?.code).toBe('offline');
    expect(voice.getState().recoveredText).toBe('saat mahine BP 130');
    expect(controller.getSnapshot().phase).toBe('ready');

    onlineFlag = true;
    expect(voice.getState().availability).toBe('available');
    assertAllTracksStopped();
  });

  it('I2 [DEFECT PROBE]: simulated offline toggled ON mid-recording must stop localRecognizer and prevent upload', async () => {
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    let simOnline = true;
    let uploadCalled = false;
    const localRec = createLocalRecognizer({
      recorder: (stream) => new MockMediaRecorder(stream as unknown as MediaStream) as unknown as MediaRecorder,
      upload: async () => {
        uploadCalled = true;
        return 'BP 120 by 80';
      },
      monitor: false,
    });
    const wrappedLocal = {
      ...localRec,
      start: (opts: Parameters<typeof localRec.start>[0], up: Parameters<typeof localRec.start>[1]) =>
        localRec.startWithStream!(opts, up, createTrackedStream()),
    };
    const localVoice = createVoiceCapture({
      recognizer: wrappedLocal,
      synthesis: synth.provider,
      controller,
      isOnline: () => simOnline,
      capabilities: () => ({
        recognition: 'local',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    expect(localVoice.start({ kind: 'visit_summary' })).toBe(true);
    MockMediaRecorder.instances[0]!.ondataavailable?.({ data: new Blob(['bytes'], { type: 'audio/webm' }) });
    simOnline = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    localVoice.stop();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(uploadCalled).toBe(false);
    expect(localVoice.getState().recording?.error?.code).toBe('offline');
  });

  it('J1/J2 [DEFECT PROBE]: revoking consent via controller must stop both pending permission AND active listening without external cancelSpeech wiring', async () => {
    const perm = deferred<TrackedStream>();
    const requestMicrophone = vi.fn(() => perm.promise);
    const controller = createVisitController({ clock: fixedClock });
    const beneficiaries = createBeneficiaries(fixedClock);
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
      requestMicrophone,
    });

    // J1: during pending permission
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    controller.revokeConsent();
    expect(voice.getState().recording?.status).toBe('cancelled');
    perm.resolve(createTrackedStream());
    await act(async () => { await Promise.resolve(); });
    assertAllTracksStopped();

    // J2: during active listening (voiceCapture subscribes to controller!)
    controller.consent('granted', controller.getSnapshot().context!);
    requestMicrophone.mockImplementation(async () => createTrackedStream());
    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const rec = MockSpeechRecognition.instances[0]!;
    rec.onaudiostart?.();
    controller.revokeConsent();
    expect(rec.aborted).toBe(true);
    expect(controller.getSnapshot().phase).toBe('consent_required');
  });

  it('K1/K2: NotAllowedError, NotFoundError, NotReadableError set accurate availability and allow typed/sample recovery', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const synth = makeMockSynthesis();

    for (const [errName, expectedAvail, expectedCode] of [
      ['NotAllowedError', 'permission-denied', 'not-allowed'],
      ['NotFoundError', 'microphone-unavailable', 'audio-capture'],
      ['NotReadableError', 'microphone-unavailable', 'audio-capture'],
    ] as const) {
      const controller = createVisitController({ clock: fixedClock });
      controller.start(beneficiaries[0]!, 'granted');
      const requestMicrophone = vi.fn().mockRejectedValueOnce(Object.assign(new Error(errName), { name: errName }));
      const voice = createVoiceCapture({
        recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
        synthesis: synth.provider,
        controller,
        isOnline: () => true,
        capabilities: () => ({
          recognition: 'standard',
          recognitionSupported: true,
          synthesisSupported: true,
          hindiVoiceAvailable: true,
        }),
        requestMicrophone,
      });
      expect(voice.start({ kind: 'visit_summary' })).toBe(true);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(voice.getState().availability).toBe(expectedAvail);
      expect(voice.getState().recording?.error?.code).toBe(expectedCode);
      expect(voice.start({ kind: 'visit_summary' })).toBe(false);
      expect(requestMicrophone).toHaveBeenCalledTimes(1);

      await controller.submitTranscript('Saat mahine, BP 120 by 80, ek hafte baad', 'typed', controller.getSnapshot().context!);
      expect(controller.getSnapshot().phase).toBe('extracted');
    }
  });

  it('L1/L2/L3: 503, 500, and 120s slow local model timeout clean up resources and keep retry usable', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const synth = makeMockSynthesis();

    for (const scenario of ['503', '500', 'timeout'] as const) {
      const controller = createVisitController({ clock: fixedClock });
      controller.start(beneficiaries[0]!, 'granted');
      const localRec = createLocalRecognizer({
        recorder: (stream) => new MockMediaRecorder(stream as unknown as MediaStream) as unknown as MediaRecorder,
        upload: scenario === 'timeout'
          ? (_blob, signal) => new Promise((_res, rej) => {
            signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
          })
          : async () => {
            throw new Error(scenario === '503' ? 'service-not-ready' : 'network');
          },
        monitor: false,
      });
      const wrapped = {
        ...localRec,
        start: (opts: Parameters<typeof localRec.start>[0], up: Parameters<typeof localRec.start>[1]) =>
          localRec.startWithStream!(opts, up, createTrackedStream()),
      };
      const voice = createVoiceCapture({
        recognizer: wrapped,
        synthesis: synth.provider,
        controller,
        isOnline: () => true,
        capabilities: () => ({
          recognition: 'local',
          recognitionSupported: true,
          synthesisSupported: true,
          hindiVoiceAvailable: true,
        }),
      });
      expect(voice.start({ kind: 'visit_summary' })).toBe(true);
      MockMediaRecorder.instances.at(-1)!.ondataavailable?.({ data: new Blob(['data'], { type: 'audio/webm' }) });
      voice.stop();
      if (scenario === 'timeout') {
        await act(async () => { await vi.advanceTimersByTimeAsync(120_100); });
      } else {
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      }
      expect(voice.getState().recording?.status).toBe('error');
      expect(voice.getState().recording?.error?.code).toBe(scenario === '503' ? 'service-not-ready' : 'network');
      expect(voice.getState().availability).toBe('available');
      expect(voice.isBusy?.()).toBe(false);
      assertAllTracksStopped();
    }
  });

  it('L4: duplicate onresult deduplicates, empty final preserves recovery interimText, and pause restart joins segments once', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const c4 = createVisitController({ clock: fixedClock });
    c4.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const v4 = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller: c4,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    v4.start({ kind: 'visit_summary' });
    const run1 = MockSpeechRecognition.instances[0]!;
    run1.onaudiostart?.();
    run1.onresult?.(makeRecognitionEvent([{ transcript: 'BP 130 by 90', isFinal: true }], 0));
    run1.onresult?.(makeRecognitionEvent([{ transcript: 'BP 130 by 90', isFinal: true }], 0));
    run1.onresult?.(makeRecognitionEvent([{ transcript: 'unfinalized interim', isFinal: false }], 1));
    run1.onresult?.(makeRecognitionEvent([{ transcript: '', isFinal: true }], 1));
    expect(v4.getState().recording?.finalText).toBe('BP 130 by 90');
    expect(v4.getState().recording?.interimText).toBe('unfinalized interim');
    run1.onresult?.(makeRecognitionEvent([
      { transcript: 'BP 130 by 90', isFinal: true },
      { transcript: 'saat mahine,', isFinal: true },
    ], 1));
    expect(v4.getState().recording?.interimText).toBe('');

    run1.onend?.();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const run2 = MockSpeechRecognition.instances[1]!;
    run2.onaudiostart?.();
    run2.onresult?.(makeRecognitionEvent([{ transcript: 'ek hafte baad', isFinal: true }], 0));
    v4.stop();
    run2.onend?.();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(c4.getSnapshot().phase).toBe('extracted');
    expect(c4.getSnapshot().submittedTranscript).toBe('BP 130 by 90 saat mahine, ek hafte baad');
  });

  it('L5/L6: late callbacks after reset() are dropped and TTS/mic are mutually exclusive', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const synth = makeMockSynthesis();
    let voiceRef: ReturnType<typeof createVoiceCapture> | null = null;
    const controller = createVisitController({
      clock: fixedClock,
      cancelSpeech: () => {
        synth.provider.cancel();
        voiceRef?.cancel();
      },
    });
    controller.start(beneficiaries[0]!, 'granted');
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });
    voiceRef = voice;

    await controller.submitTranscript('BP 130 by 90, saat mahine, ek hafte baad', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    expect(controller.getSnapshot().phase).toBe('confirming');

    const prompt = controller.getSnapshot().engine!.activePrompt!;
    void voice.speak({ sessionId: prompt.sessionId, language: 'hi-IN', text: 'BP एक सौ तीस बाय नब्बे। सही है?' }).catch(() => undefined);
    expect(synth.isSpeaking()).toBe(true);
    expect(voice.start({ kind: 'confirmation', prompt })).toBe(true);
    expect(synth.isSpeaking()).toBe(false);

    const confirmRun = MockSpeechRecognition.instances[0]!;
    confirmRun.onaudiostart?.();
    controller.reset();
    expect(confirmRun.aborted).toBe(true);
    confirmRun.onresult?.(makeRecognitionEvent([{ transcript: 'हाँ', isFinal: true }]));
    confirmRun.onend?.();
    expect(controller.getSnapshot().phase).toBe('idle');
    expect(controller.getSnapshot().engine).toBeNull();
    expect(getLocalSpeechStatus().state).toBe('unavailable');
    expect(detectSpeechCapabilities().recognitionSupported).toBe(true);
    assertAllTracksStopped();
  });

  it('M1 [DEFECT PROBE]: exceeding 8MB local audio emits audio-too-large instead of permanently bricking mic as microphone-unavailable', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const controller = createVisitController({ clock: fixedClock });
    controller.start(beneficiaries[0]!, 'granted');
    const synth = makeMockSynthesis();
    const localRec = createLocalRecognizer({
      recorder: (stream) => new MockMediaRecorder(stream as unknown as MediaStream) as unknown as MediaRecorder,
      monitor: false,
    });
    const wrapped = {
      ...localRec,
      start: (opts: Parameters<typeof localRec.start>[0], up: Parameters<typeof localRec.start>[1]) =>
        localRec.startWithStream!(opts, up, createTrackedStream()),
    };
    const voice = createVoiceCapture({
      recognizer: wrapped,
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'local',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    const bigBlob = new Blob([new Uint8Array(8 * 1024 * 1024 + 10)], { type: 'audio/webm' });
    MockMediaRecorder.instances[0]!.ondataavailable?.({ data: bigBlob });
    await act(async () => { await Promise.resolve(); });

    expect(voice.getState().recording?.error?.code).toBe('audio-too-large');
    expect(voice.getState().availability).toBe('available');
    assertAllTracksStopped();
  });

  it('M2 [DEFECT PROBE]: ConfirmationScreen gives clear user feedback or recovery box when ambiguous speech ("हाँ नहीं") fails confirmation', async () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const controller = createVisitController({ clock: fixedClock });
    controller.start(beneficiaries[0]!, 'granted');
    await controller.submitTranscript('BP 130 by 90, saat mahine, ek hafte baad', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    const synth = makeMockSynthesis();
    const voice = createVoiceCapture({
      recognizer: createBrowserRecognizer({ Recognition: MockSpeechRecognition }),
      synthesis: synth.provider,
      controller,
      isOnline: () => true,
      capabilities: () => ({
        recognition: 'standard',
        recognitionSupported: true,
        synthesisSupported: true,
        hindiVoiceAvailable: true,
      }),
    });

    const snap = controller.getSnapshot();
    render(<ConfirmationScreen snapshot={snap} controller={controller} synthesis={synth.provider} voice={voice} />);

    fireEvent.click(document.querySelector('.mic-control-button')!);
    const run = MockSpeechRecognition.instances[0]!;
    await act(async () => {
      run.onaudiostart?.();
      run.onresult?.(makeRecognitionEvent([{ transcript: 'हाँ नहीं', isFinal: true }]));
      voice.stop();
      run.onend?.();
    });

    // Prompt must NOT advance
    expect(controller.getSnapshot().engine?.activePrompt?.field).toBe('bp');
    expect(voice.getState().failures).toBe(1);
    // Strict UX invariant: status/recovery message should tell user why "हाँ नहीं" did not advance (not silent empty status!)
    const statusText = document.querySelector('.mic-control-status')?.textContent?.trim() ?? '';
    expect(statusText.length).toBeGreaterThan(0);
  });

  it('M3 [DEFECT PROBE]: rapid double-click on Delete Vocabulary must be idempotent without showing STALE_GENERATION storage error', async () => {
    const repo = createLocalVisitRepository({ clock: fixedClock });
    const seeded = repo.getSnapshot()!;
    const now = fixedClock().toISOString();
    const res = repo.updateVocabulary('local-demo', [
      {
        id: 'v1',
        alias: 'कमजोरी',
        normalizedAlias: 'कमजोरी',
        target: { kind: 'symptom', code: 'fever' },
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ], seeded.vocabulary!.version);
    expect(res.ok).toBe(true);

    const vocab = {
      version: repo.getSnapshot()!.vocabulary!.version,
      scopeId: 'local-demo',
      entries: repo.getSnapshot()!.vocabulary!.scopes['local-demo']!,
    };
    render(
      <VocabularyManager
        beneficiaries={seeded.beneficiaries}
        vocabulary={vocab}
        repository={repo}
      />,
    );

    const deleteBtn = screen.getByRole('button', { name: /हटाएँ — कमजोरी/ });
    // Simulate rapid double-click before React re-renders with incremented vocabulary.version
    fireEvent.click(deleteBtn);
    fireEvent.click(deleteBtn);

    expect(repo.getSnapshot()!.vocabulary!.scopes['local-demo']).toHaveLength(0);
    expect(screen.queryByTestId('vocabulary-storage-error')).toBeNull();
  });

  it('M4: createPreferredRecognizer stops stream and falls back cleanly when localSpeech becomes unavailable', async () => {
    speechStatusPayload = { available: false, state: 'unavailable', model: '' };
    await checkLocalSpeech();
    const pref = createPreferredRecognizer();
    const stream = createTrackedStream();
    const snapshots: string[] = [];
    const started = pref.startWithStream!(
      { recordingId: 'rec-1', isOnline: () => true },
      (s) => snapshots.push(s.status),
      stream,
    );
    expect(started).toBe(true);
    expect(stream.tracks[0]!.stopped).toBe(true); // stream stopped when using browser recognizer
    pref.cancel();
    expect(pref.isActive()).toBe(false);
    expect(snapshots.at(-1)).toBe('cancelled');
  });
});
