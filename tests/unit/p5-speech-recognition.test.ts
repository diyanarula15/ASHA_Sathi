import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserRecognizer, type BrowserRecognitionLike } from '../../src/services/speech/recognition';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';

class BrowserRun {
  static current: BrowserRecognitionLike;
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  constructor() {
    BrowserRun.current = this as unknown as BrowserRecognitionLike;
  }
  start() { this.fireStart(); }
  stop() { BrowserRun.current.onend?.(); }
  abort() {}
  fireStart() { this.onstart?.(); this.fireAudioStart(); }
  fireAudioStart() { this.onaudiostart?.(); }
}

function result(...segments: [string, boolean][]) {
  BrowserRun.current.onresult?.({
    resultIndex: 0,
    results: segments.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
  });
}

function startRecording() {
  const snapshots: RecordingSnapshot[] = [];
  const recognition = createBrowserRecognizer({ Recognition: BrowserRun as unknown as new () => BrowserRecognitionLike });
  expect(recognition.start({ recordingId: 'session', isOnline: () => true }, (next) => snapshots.push(next))).toBe(true);
  return { recognition, latest: () => snapshots.at(-1) };
}

describe('Phase 5 recognition regressions', () => {
  afterEach(() => vi.useRealTimers());

  it('stops three seconds after the last speech result despite quiet browser restarts', () => {
    vi.useFakeTimers();
    const { latest } = startRecording();
    result(['सात महीने', true]);
    vi.advanceTimersByTime(1_200);
    BrowserRun.current.onend?.();
    vi.advanceTimersByTime(1_200);
    BrowserRun.current.onend?.();
    vi.advanceTimersByTime(599);
    expect(latest()?.endReason).toBeNull();
    vi.advanceTimersByTime(1);
    expect(latest()).toMatchObject({ status: 'completed', endReason: 'silence', finalText: 'सात महीने' });
  });

  it('keeps unresolved text from past browser runs after another run finalizes its own text', () => {
    vi.useFakeTimers();
    const { latest, recognition } = startRecording();
    result(['सात महीने', true], ['BP 130', false]);
    BrowserRun.current.onend?.();
    vi.advanceTimersByTime(0);
    result(['एक हफ्ते बाद', true]);
    recognition.stop();
    expect(latest()).toMatchObject({
      status: 'completed', finalText: 'सात महीने एक हफ्ते बाद', interimText: 'BP 130',
    });
    vi.clearAllTimers();
  });
});
