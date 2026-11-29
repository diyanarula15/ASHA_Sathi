import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalRecognizer, type LocalRecognizerDependencies } from '../../src/services/speech/localRecognizer';
import type { LiveRecognizer, RecordingSnapshot } from '../../src/services/speech/contracts';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

type Handlers = {
  onstart: (() => void) | null;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
};

function harness(deps: Omit<LocalRecognizerDependencies, 'recorder'> = {}, useDefaultUpload = false) {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  const stream = { getTracks: () => tracks };
  const handlers: Handlers = { onstart: null, ondataavailable: null, onstop: null, onerror: null };
  const recorder = {
    state: 'inactive',
    mimeType: 'audio/webm;codecs=opus',
    start: vi.fn(() => { recorder.state = 'recording'; }),
    stop: vi.fn(() => { recorder.state = 'inactive'; }),
    set onstart(value: Handlers['onstart']) { handlers.onstart = value; },
    get onstart() { return handlers.onstart; },
    set ondataavailable(value: Handlers['ondataavailable']) { handlers.ondataavailable = value; },
    get ondataavailable() { return handlers.ondataavailable; },
    set onstop(value: Handlers['onstop']) { handlers.onstop = value; },
    get onstop() { return handlers.onstop; },
    set onerror(value: Handlers['onerror']) { handlers.onerror = value; },
    get onerror() { return handlers.onerror; },
    emitData(data: Blob) { handlers.ondataavailable?.({ data }); },
    emitStop() { handlers.onstop?.(); },
    emitError() { handlers.onerror?.(); },
  };
  const upload = vi.fn<NonNullable<LocalRecognizerDependencies['upload']>>(
    deps.upload ?? (async () => 'recognized text'),
  );
  const recognizer = createLocalRecognizer({
    ...deps,
    monitor: false,
    recorder: () => recorder as unknown as MediaRecorder,
    ...(useDefaultUpload ? {} : { upload }),
  });
  const updates: RecordingSnapshot[] = [];
  const begin = (
    update: (snapshot: RecordingSnapshot) => void = (snapshot) => updates.push(snapshot),
    context?: string,
  ) =>
    recognizer.startWithStream!({ recordingId: 'recording-1', isOnline: () => true, context }, update, stream);
  return { recognizer, stream, tracks, recorder, handlers, upload, updates, begin };
}

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('local MediaRecorder recognizer', () => {
  it('uploads final recorder bytes once, completes once, and releases tracks', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const h = harness();
    expect(h.begin()).toBe(true);
    h.handlers.onstart?.();
    h.recorder.emitData(new Blob(['audio bytes'], { type: 'audio/webm' }));
    h.recognizer.stop();
    h.recorder.emitStop();
    h.recorder.emitStop();
    await flush();

    expect(h.upload).toHaveBeenCalledTimes(1);
    const [audio, signal] = h.upload.mock.calls[0]!;
    expect(audio).toBeInstanceOf(Blob);
    expect(audio.size).toBe(11);
    expect(signal.aborted).toBe(true); // session teardown aborts any remaining request work
    expect(h.updates.filter((item) => item.status === 'completed')).toHaveLength(1);
    expect(h.updates.at(-1)?.finalText).toBe('recognized text');
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(h.recognizer.isActive()).toBe(false);
    const diagnostics = debug.mock.calls.flat().join(' ');
    expect(diagnostics).not.toContain('recognized text');
    expect(diagnostics).not.toContain('audio bytes');
  });

  it('cancel before the recorder start event releases the stream and ignores late recorder events', () => {
    const h = harness();
    expect(h.begin()).toBe(true);
    h.recognizer.cancel();
    h.handlers.onstart?.();
    h.recorder.emitData(new Blob(['late audio']));
    h.recorder.emitStop();

    expect(h.recorder.start).toHaveBeenCalledTimes(1);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.updates.filter((item) => item.status === 'cancelled')).toHaveLength(1);
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(h.recognizer.isActive()).toBe(false);
  });

  it('cancel during inference aborts upload and suppresses late transcript output', async () => {
    let resolveUpload!: (text: string) => void;
    const h = harness({ upload: vi.fn(() => new Promise<string>((resolve) => { resolveUpload = resolve; })) });
    expect(h.begin()).toBe(true);
    h.handlers.onstart?.();
    h.recorder.emitData(new Blob(['audio']));
    h.recognizer.stop();
    h.recorder.emitStop();
    await flush();
    expect(h.upload).toHaveBeenCalledTimes(1);
    const signal = h.upload.mock.calls[0]![1];

    h.recognizer.cancel();
    resolveUpload('late transcript');
    await flush();

    expect(signal.aborted).toBe(true);
    expect(h.updates.filter((item) => item.status === 'cancelled')).toHaveLength(1);
    expect(h.updates.some((item) => item.finalText === 'late transcript')).toBe(false);
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(h.recognizer.isActive()).toBe(false);
  });

  it('cleans up when MediaRecorder construction or startup throws', () => {
    // Replace the adapter with one whose recorder factory throws before a recorder exists.
    const recognizer = createLocalRecognizer({ monitor: false, recorder: () => { throw new Error('unsupported'); } });
    const tracks = [{ stop: vi.fn() }];
    const stream = { getTracks: () => tracks };
    const updates: RecordingSnapshot[] = [];
    expect(recognizer.startWithStream!({ recordingId: 'throw', isOnline: () => true }, (value) => updates.push(value), stream)).toBe(false);
    expect(updates.at(-1)?.status).toBe('error');
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(recognizer.isActive()).toBe(false);

    const second = harness();
    second.recorder.start.mockImplementation(() => { throw new Error('start failed'); });
    expect(second.begin()).toBe(false);
    expect(second.updates.at(-1)?.status).toBe('error');
    expect(second.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
  });

  it('settles with an error if recorder stop never completes by its deadline', () => {
    vi.useFakeTimers();
    const h = harness();
    h.begin();
    h.handlers.onstart?.();
    h.recognizer.stop();
    vi.advanceTimersByTime(2_000);

    expect(h.updates.at(-1)?.status).toBe('error');
    expect(h.updates.at(-1)?.error?.code).toBe('audio-capture');
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(h.recognizer.isActive()).toBe(false);
  });

  it('stops at the maximum duration and accepts final bytes only once', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.begin();
    h.handlers.onstart?.();
    vi.advanceTimersByTime(60_000);
    expect(h.recorder.stop).toHaveBeenCalledTimes(1);
    expect(h.updates.at(-1)?.status).toBe('stopping');
    h.recorder.emitData(new Blob(['final']));
    h.recorder.emitStop();
    await flush();
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.updates.at(-1)?.status).toBe('completed');
    expect(h.updates.at(-1)?.endReason).toBe('max-duration');
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
  });

  it('allows an observer to synchronously cancel during connecting without resurrecting capture', () => {
    const h = harness();
    const statuses: RecordingSnapshot['status'][] = [];
    expect(h.begin((snapshot) => {
      statuses.push(snapshot.status);
      if (snapshot.status === 'connecting') h.recognizer.cancel();
    })).toBe(false);

    expect(h.recorder.start).not.toHaveBeenCalled();
    expect(statuses.filter((status) => status === 'cancelled')).toHaveLength(1);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(h.recognizer.isActive()).toBe(false);
  });

  it('does not restart recording when an observer synchronously stops during connecting', () => {
    const h = harness();
    const statuses: RecordingSnapshot['status'][] = [];
    h.begin((snapshot) => {
      statuses.push(snapshot.status);
      if (snapshot.status === 'connecting') h.recognizer.stop();
    });

    expect(h.recorder.start).not.toHaveBeenCalled();
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
    expect(statuses).toContain('cancelled');
    expect(statuses.filter((status) => ['completed', 'error', 'cancelled'].includes(status))).toHaveLength(1);
    expect(h.recognizer.isActive()).toBe(false);
  });

  it('does not stop tracks before onstop fires and stops them once onstop runs', async () => {
    const h = harness();
    expect(h.begin()).toBe(true);
    h.handlers.onstart?.();
    h.recorder.emitData(new Blob(['chunk'], { type: 'audio/webm' }));
    h.recognizer.stop();

    expect(h.tracks.every((track) => track.stop.mock.calls.length === 0)).toBe(true);

    h.recorder.emitStop();
    await flush();
    expect(h.tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true);
  });

  it.each([
    [413, 'audio-too-large'],
    [400, 'invalid-audio'],
    [415, 'invalid-audio'],
    [422, 'invalid-audio'],
    [403, 'service-not-allowed'],
    [503, 'service-not-ready'],
    [429, 'service-not-ready'],
    [500, 'network'],
  ] as const)('maps HTTP %i from /api/speech/transcribe to %s', async (status, expectedCode) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/speech/status')) {
        return new Response(JSON.stringify({ available: false }), { status: 503 });
      }
      return new Response('{}', { status });
    });
    vi.stubGlobal('fetch', fetchMock);
    const h = harness({}, true);
    expect(h.begin()).toBe(true);
    h.handlers.onstart?.();
    h.recorder.emitData(new Blob(['audio'], { type: 'audio/webm' }));
    h.recognizer.stop();
    h.recorder.emitStop();
    await flush();
    await flush();

    expect(h.updates.at(-1)).toMatchObject({ status: 'error', error: { code: expectedCode, recoverable: true } });
  });

  it('passes X-Speech-Context header when options.context is provided', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: 'ठीक है' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const h = harness({}, true);
    expect(h.begin(undefined, 'visit_summary')).toBe(true);
    h.handlers.onstart?.();
    h.recorder.emitData(new Blob(['audio'], { type: 'audio/webm' }));
    h.recognizer.stop();
    h.recorder.emitStop();
    await flush();
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-Speech-Context']).toBe('visit_summary');
    expect(h.updates.at(-1)).toMatchObject({ status: 'completed', finalText: 'ठीक है' });
  });
});

describe('voice capture stream handoff', () => {
  it('passes the authorized stream to startWithStream without stopping it first', async () => {
    const tracks = [{ stop: vi.fn() }];
    const stream = { getTracks: () => tracks };
    const startWithStream = vi.fn<NonNullable<LiveRecognizer['startWithStream']>>(() => true);
    const recognizer = {
      start: vi.fn(() => false), startWithStream, stop: vi.fn(), cancel: vi.fn(), isActive: () => false,
    } as unknown as LiveRecognizer;
    const synthesis: SpeechSynthesisProvider = { getVoices: () => [], speak: async () => undefined, cancel: vi.fn() };
    const controller = createVisitController({ clock: fixedClock });
    const capabilities: SpeechCapabilities = {
      recognition: 'standard', recognitionSupported: true, synthesisSupported: false, hindiVoiceAvailable: false,
    };
    const voice = createVoiceCapture({ recognizer, synthesis, controller, isOnline: () => true,
      capabilities: () => capabilities, requestMicrophone: async () => stream, createId: () => 'capture-id' });
    controller.start(createBeneficiaries(fixedClock)[0]!, 'granted');

    expect(voice.start({ kind: 'visit_summary' })).toBe(true);
    await flush();

    expect(startWithStream).toHaveBeenCalledTimes(1);
    expect(startWithStream.mock.calls[0]?.[2]).toBe(stream);
    expect(recognizer.start).not.toHaveBeenCalled();
    expect(tracks[0]!.stop).not.toHaveBeenCalled();
    voice.cancel();
  });
});
