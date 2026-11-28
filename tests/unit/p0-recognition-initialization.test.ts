import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserRecognizer, type BrowserRecognitionLike } from '../../src/services/speech/recognition';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';

function harness(startError?: unknown, onUpdate?: (snapshot: RecordingSnapshot) => void) {
  const runs: BrowserRecognitionLike[] = [];
  class Run {
    constructor() { runs.push(this as unknown as BrowserRecognitionLike); }
    start = vi.fn(() => { if (startError) throw startError; });
    stop = vi.fn();
    abort = vi.fn();
  }
  const snapshots: RecordingSnapshot[] = [];
  const recognizer = createBrowserRecognizer({ Recognition: Run as unknown as new () => BrowserRecognitionLike });
  const begin = () => recognizer.start({ recordingId: 'initialization', isOnline: () => true }, (s) => {
    snapshots.push(s);
    onUpdate?.(s);
  });
  const current = () => runs.at(-1)!;
  const latest = () => snapshots.at(-1)!;
  const final = (text = 'सात महीने') => current().onresult?.({
    resultIndex: 0,
    results: [Object.assign([{ transcript: text }], { isFinal: true })],
  });
  return { runs, snapshots, recognizer, begin, current, latest, final };
}

describe('P0 independent recognition initialization', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('an insecure browser context fails before constructing a microphone run', () => {
    vi.stubGlobal('window', { isSecureContext: false });
    const h = harness();
    expect(h.begin()).toBe(false);
    expect(h.runs).toHaveLength(0);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'insecure-context' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a browser that never starts reaches connection timeout, never user no-speech', () => {
    const h = harness();
    h.begin();
    vi.advanceTimersByTime(15_000);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'connection-timeout' } });
    expect(h.snapshots.some((s) => s.status === 'listening')).toBe(false);
    expect(h.snapshots.some((s) => s.error?.code === 'no-speech')).toBe(false);
  });

  it('keeps the full connection deadline after onstart without microphone readiness', () => {
    const h = harness();
    h.begin();
    h.current().onstart?.();
    expect(h.latest().status).toBe('connecting');
    vi.advanceTimersByTime(14_999);
    expect(h.latest()).toMatchObject({ status: 'connecting', error: null });
    vi.advanceTimersByTime(1);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'connection-timeout' } });
  });

  it('delayed audio readiness grants eight full seconds for speech and duplicate ready events cannot extend it', () => {
    const h = harness();
    h.begin();
    h.current().onstart?.();
    vi.advanceTimersByTime(12_000);
    h.current().onaudiostart?.();
    expect(h.latest()).toMatchObject({ status: 'listening', error: null });
    vi.advanceTimersByTime(7_000);
    h.current().onaudiostart?.();
    vi.advanceTimersByTime(999);
    expect(h.latest().status).toBe('listening');
    vi.advanceTimersByTime(1);
    expect(h.latest()).toMatchObject({ status: 'error', endReason: 'no-speech', error: { code: 'no-speech' } });
  });

  it('a restart waits for its own audio event and has its own bounded connection deadline', () => {
    const h = harness();
    h.begin();
    const old = h.current();
    const staleStart = old.onstart;
    const staleAudio = old.onaudiostart;
    old.onaudiostart?.();
    vi.advanceTimersByTime(1_100);
    old.onend?.();
    vi.advanceTimersByTime(0);
    expect(h.runs).toHaveLength(2);
    expect(h.latest().status).toBe('connecting');
    staleStart?.();
    staleAudio?.();
    h.current().onstart?.();
    vi.advanceTimersByTime(14_999);
    expect(h.latest()).toMatchObject({ status: 'connecting', error: null });
    vi.advanceTimersByTime(1);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'connection-timeout' } });
  });

  it('still ends three seconds after speech when the next browser run is not ready', () => {
    const h = harness();
    h.begin();
    h.current().onaudiostart?.();
    h.final();
    vi.advanceTimersByTime(1_200);
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(1_799);
    expect(h.latest().endReason).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.latest()).toMatchObject({ status: 'stopping', endReason: 'silence', finalText: 'सात महीने' });
    vi.advanceTimersByTime(1_500);
    expect(h.latest()).toMatchObject({ status: 'completed', endReason: 'silence' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the sixty second session cap across delayed readiness and restarts', () => {
    const h = harness();
    h.begin();
    vi.advanceTimersByTime(12_000);
    h.current().onaudiostart?.();
    h.current().onspeechstart?.();
    vi.advanceTimersByTime(20_000);
    h.final();
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(1_000);
    h.current().onaudiostart?.();
    h.current().onspeechstart?.();
    vi.advanceTimersByTime(26_999);
    expect(h.latest().endReason).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.latest()).toMatchObject({ status: 'stopping', endReason: 'max-duration' });
    vi.advanceTimersByTime(1_500);
    expect(h.latest()).toMatchObject({ status: 'completed', endReason: 'max-duration' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['connecting', 'listening'] as const)('cancel during %s removes every timer and rejects saved callbacks', (status) => {
    const h = harness();
    h.begin();
    if (status === 'listening') h.current().onaudiostart?.();
    const callbacks = [h.current().onstart, h.current().onaudiostart, h.current().onend];
    const error = h.current().onerror;
    h.recognizer.cancel();
    const length = h.snapshots.length;
    expect(h.latest().status).toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0);
    callbacks.forEach((callback) => callback?.());
    error?.({ error: 'network' });
    vi.advanceTimersByTime(120_000);
    expect(h.snapshots).toHaveLength(length);
    expect(h.runs).toHaveLength(1);
  });

  it('stop while connecting cannot be undone by late service/audio readiness', () => {
    const h = harness();
    h.begin();
    const service = h.current().onstart;
    const audio = h.current().onaudiostart;
    h.recognizer.stop();
    expect(h.latest()).toMatchObject({ status: 'stopping', endReason: 'stopped' });
    service?.();
    audio?.();
    expect(h.latest().status).toBe('stopping');
    vi.advanceTimersByTime(1_500);
    expect(h.latest()).toMatchObject({ status: 'completed', endReason: 'stopped', error: null });
    vi.advanceTimersByTime(30_000);
    expect(h.runs).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancellation from the reconnecting update prevents the replacement microphone start', () => {
    let cancel: () => void = () => undefined;
    const h = harness(undefined, (snapshot) => {
      if (snapshot.status === 'connecting' && snapshot.runCount === 2) cancel();
    });
    cancel = () => h.recognizer.cancel();
    h.begin();
    h.current().onaudiostart?.();
    vi.advanceTimersByTime(1_100);
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    expect(h.latest().status).toBe('cancelled');
    expect(h.current().start).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop from the reconnecting update cannot start capture after requesting it to stop', () => {
    let stop: () => void = () => undefined;
    const h = harness(undefined, (snapshot) => {
      if (snapshot.status === 'connecting' && snapshot.runCount === 2) stop();
    });
    stop = () => h.recognizer.stop();
    h.begin();
    h.current().onaudiostart?.();
    vi.advanceTimersByTime(1_100);
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    expect(h.latest().status).toBe('stopping');
    expect(h.current().start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_500);
    expect(h.latest()).toMatchObject({ status: 'completed', endReason: 'stopped' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a cancelled session cannot make its replacement ready or cancel its connection deadline', () => {
    const h = harness();
    h.begin();
    const staleAudio = h.current().onaudiostart;
    const staleStart = h.current().onstart;
    h.recognizer.cancel();
    h.begin();
    staleAudio?.();
    staleStart?.();
    expect(h.latest().status).toBe('connecting');
    vi.advanceTimersByTime(15_000);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'connection-timeout' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['before-service-start', 'after-service-start'] as const)('browser no-speech %s is a service startup failure', (phase) => {
    const h = harness();
    h.begin();
    if (phase === 'after-service-start') h.current().onstart?.();
    vi.advanceTimersByTime(2_000);
    h.current().onerror?.({ error: 'no-speech' });
    h.current().onend?.();
    expect(h.latest()).toMatchObject({ status: 'error', endReason: 'error', error: { code: 'service-not-ready' } });
    vi.advanceTimersByTime(30_000);
    expect(h.runs).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a browser end before audio readiness is not retried as if the user stayed silent', () => {
    const h = harness();
    h.begin();
    h.current().onstart?.();
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'service-not-ready' } });
    expect(h.runs).toHaveLength(1);
  });

  it('a ready restart receives a fresh speech window after waiting for capture', () => {
    const h = harness();
    h.begin();
    h.current().onaudiostart?.();
    vi.advanceTimersByTime(6_000);
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(12_000);
    h.current().onaudiostart?.();
    vi.advanceTimersByTime(7_999);
    expect(h.latest()).toMatchObject({ status: 'listening', error: null });
    vi.advanceTimersByTime(1);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'no-speech' } });
  });

  it('real browser no-speech after audio readiness still permits exactly one retry', () => {
    const h = harness();
    h.begin();
    h.current().onaudiostart?.();
    vi.advanceTimersByTime(1_100);
    h.current().onerror?.({ error: 'no-speech' });
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    expect(h.runs).toHaveLength(2);
    h.current().onaudiostart?.();
    h.current().onerror?.({ error: 'no-speech' });
    h.current().onend?.();
    vi.advanceTimersByTime(0);
    expect(h.latest()).toMatchObject({ status: 'error', endReason: 'no-speech', error: { code: 'no-speech' } });
    expect(h.runs).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['not-allowed', false],
    ['audio-capture', false],
    ['network', true],
  ] as const)('preserves browser %s failures during initialization', (code, recoverable) => {
    const h = harness();
    h.begin();
    h.current().onerror?.({ error: code });
    expect(h.latest()).toMatchObject({ status: 'error', error: { code, recoverable } });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(30_000);
    expect(h.runs).toHaveLength(1);
  });

  it.each([
    ['NotAllowedError', 'not-allowed', false],
    ['SecurityError', 'service-not-allowed', false],
    ['NotFoundError', 'audio-capture', false],
    ['NotReadableError', 'audio-capture', false],
    ['NetworkError', 'network', true],
    ['InvalidStateError', 'start-failed', true],
  ] as const)('maps thrown %s by exact exception name', (name, code, recoverable) => {
    const h = harness(Object.assign(new Error('opaque failure'), { name }));
    expect(h.begin()).toBe(false);
    expect(h.latest()).toMatchObject({ status: 'error', error: { code, recoverable } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not infer permission denial from misleading exception message text', () => {
    const h = harness(new Error('NotAllowedError network denied microphone'));
    h.begin();
    expect(h.latest()).toMatchObject({ status: 'error', error: { code: 'start-failed', recoverable: true } });
  });

  it('diagnostics retain exact browser no-speech when the snapshot classifies startup failure', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const h = harness();
    h.begin();
    h.current().onerror?.({ error: 'no-speech' });
    expect(h.latest()).toMatchObject({ error: { code: 'service-not-ready' } });
    const entries = debug.mock.calls.flat();
    expect(entries).toContainEqual(expect.objectContaining({ event: 'onerror', code: 'no-speech' }));
  });

  it('diagnostics never contain recognized words or exception message text', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const secret = 'p0-patient-secret-unique-sentinel';
    const h = harness();
    h.begin();
    h.current().onaudiostart?.();
    h.final(secret);
    h.recognizer.cancel();
    const failed = harness(Object.assign(new Error(secret), { name: 'NetworkError' }));
    failed.begin();
    expect(debug.mock.calls.flat()).toContainEqual(expect.objectContaining({ event: 'onresult' }));
    expect(debug.mock.calls.flat()).toContainEqual(expect.objectContaining({ event: 'start-threw', exceptionName: 'NetworkError' }));
    expect(JSON.stringify(debug.mock.calls)).not.toContain(secret);
    const entryKeys = debug.mock.calls.flat().filter((value) => typeof value === 'object' && value !== null)
      .flatMap((value) => Object.keys(value));
    expect(entryKeys.every((key) => ['event', 'timestamp', 'elapsedMs', 'run', 'code', 'exceptionName', 'status'].includes(key))).toBe(true);
  });
});
