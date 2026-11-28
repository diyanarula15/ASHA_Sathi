import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserRecognizer } from '../../src/services/speech/recognition';
import type {
  BrowserRecognitionEventLike, BrowserRecognitionLike,
} from '../../src/services/speech/recognition';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';

type Segment = [text: string, isFinal: boolean];

function resultEvent(segments: readonly Segment[], resultIndex = 0): BrowserRecognitionEventLike {
  return {
    resultIndex,
    results: segments.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
  };
}

/** A browser run that the test drives by hand. */
class FakeRun implements BrowserRecognitionLike {
  lang = '';
  interimResults = false;
  continuous = true;
  maxAlternatives = 0;
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onsoundstart: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onspeechend: (() => void) | null = null;
  onsoundend: (() => void) | null = null;
  onaudioend: (() => void) | null = null;
  onnomatch: (() => void) | null = null;
  onresult: ((event: BrowserRecognitionEventLike) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  starts = 0;
  stops = 0;
  aborts = 0;

  start(): void { this.starts += 1; }
  stop(): void { this.stops += 1; }
  abort(): void { this.aborts += 1; }

  /** Ordinary browser start includes both service startup and confirmed audio capture. */
  fireStart(): void { this.onstart?.(); this.fireAudioStart(); }
  fireAudioStart(): void { this.onaudiostart?.(); }
  fireSoundStart(): void { this.onsoundstart?.(); }
  fireSoundEnd(): void { this.onsoundend?.(); }
  fireSpeechStart(): void { this.onspeechstart?.(); }
  fireSpeechEnd(): void { this.onspeechend?.(); }
  fireResult(segments: readonly Segment[], resultIndex = 0): void {
    this.onresult?.(resultEvent(segments, resultIndex));
  }
  fireError(error: string): void { this.onerror?.({ error }); }
  fireEnd(): void { this.onend?.(); }
}

function fakeEngine(startError?: Error) {
  const instances: FakeRun[] = [];
  class Recognition extends FakeRun {
    constructor() {
      super();
      instances.push(this);
    }
    start(): void {
      if (startError) throw startError;
      super.start();
    }
  }
  const last = (): FakeRun => {
    const run = instances.at(-1);
    if (!run) throw new Error('no browser run was created');
    return run;
  };
  return { Recognition, instances, last };
}

function setup(options: { startError?: Error } = {}) {
  const engine = fakeEngine(options.startError);
  const net = { online: true };
  const updates: RecordingSnapshot[] = [];
  const recognizer = createBrowserRecognizer({ Recognition: engine.Recognition });
  const begin = (recordingId = 'rec-1'): boolean => recognizer.start(
    { recordingId, isOnline: () => net.online },
    (snapshot) => updates.push(snapshot),
  );
  const latest = (): RecordingSnapshot => {
    const snapshot = updates.at(-1);
    if (!snapshot) throw new Error('no snapshot was emitted');
    return snapshot;
  };
  /** Ends the current run and advances past the restart macrotask. */
  const endRun = (segments: readonly Segment[] = []): void => {
    const run = engine.last();
    if (segments.length) run.fireResult(segments);
    run.fireEnd();
    vi.advanceTimersByTime(0);
  };
  return { engine, net, updates, recognizer, begin, latest, endRun };
}

describe('browser recognizer: capability and start', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('detects the standard SpeechRecognition constructor and configures hi-IN runs', () => {
    const engine = fakeEngine();
    vi.stubGlobal('window', { SpeechRecognition: engine.Recognition });
    const recognizer = createBrowserRecognizer();
    expect(recognizer.start({ recordingId: 'r', isOnline: () => true }, () => undefined)).toBe(true);
    expect(engine.instances).toHaveLength(1);
    expect(engine.last()).toMatchObject({
      lang: 'hi-IN', interimResults: true, continuous: false, maxAlternatives: 3,
    });
    expect(engine.last().starts).toBe(1);
    recognizer.cancel();
  });

  it('detects the webkitSpeechRecognition constructor', () => {
    const engine = fakeEngine();
    vi.stubGlobal('window', { webkitSpeechRecognition: engine.Recognition });
    const recognizer = createBrowserRecognizer();
    expect(recognizer.start({ recordingId: 'r', isOnline: () => true }, () => undefined)).toBe(true);
    expect(engine.instances).toHaveLength(1);
    recognizer.cancel();
  });

  it('reports unsupported when no constructor exists', () => {
    vi.stubGlobal('window', {});
    const updates: RecordingSnapshot[] = [];
    const recognizer = createBrowserRecognizer();
    expect(recognizer.start({ recordingId: 'r', isOnline: () => true }, (s) => updates.push(s))).toBe(false);
    expect(recognizer.isActive()).toBe(false);
    expect(updates.at(-1)).toMatchObject({
      status: 'error', error: { code: 'unsupported', recoverable: false }, recordingId: 'r',
    });
  });

  it('reports offline at start without creating a browser run', () => {
    const { engine, net, begin, latest } = setup();
    net.online = false;
    expect(begin()).toBe(false);
    expect(engine.instances).toHaveLength(0);
    expect(latest()).toMatchObject({ status: 'error', error: { code: 'offline', recoverable: true } });
  });

  it('turns a throwing start() into a recoverable start-failed error', () => {
    const { engine, begin, latest, recognizer } = setup({
      startError: new Error('InvalidStateError'),
    });
    expect(begin()).toBe(false);
    expect(engine.instances).toHaveLength(1);
    expect(latest()).toMatchObject({ status: 'error', error: { code: 'start-failed', recoverable: true } });
    expect(recognizer.isActive()).toBe(false);
  });

  it('moves connecting to listening on the run start event', () => {
    const { engine, begin, latest } = setup();
    begin();
    expect(latest().status).toBe('connecting');
    engine.last().fireAudioStart();
    expect(latest().status).toBe('listening');
  });

  it('returns false and creates no second recognizer while a session is active', () => {
    const { engine, begin, recognizer } = setup();
    expect(begin('rec-1')).toBe(true);
    expect(begin('rec-2')).toBe(false);
    expect(engine.instances).toHaveLength(1);
    expect(recognizer.isActive()).toBe(true);
    recognizer.cancel();
  });
});

describe('browser recognizer: final text and interim text', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('joins four browser runs into one session and stops without a fifth run', () => {
    const { engine, latest, begin, endRun, recognizer } = setup();
    begin();
    engine.last().fireStart();

    engine.last().fireResult([['Saat mahine', true]]);
    engine.last().fireEnd();
    expect(engine.instances).toHaveLength(1); // restart is never synchronous
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
    expect(latest().status).toBe('connecting');

    engine.last().fireStart();
    endRun([['BP 130 by 90', true]]);
    engine.last().fireStart();
    endRun([['pairon mein halki soojan', true]]);
    engine.last().fireStart();
    engine.last().fireResult([['IFA de diya, ek hafte baad follow-up', true]]);
    recognizer.stop();
    expect(engine.last().stops).toBe(1);
    engine.last().fireEnd();
    vi.advanceTimersByTime(10_000);

    expect(engine.instances).toHaveLength(4);
    expect(latest()).toMatchObject({
      status: 'completed',
      endReason: 'stopped',
      error: null,
      runCount: 4,
      finalText: 'Saat mahine BP 130 by 90 pairon mein halki soojan IFA de diya, ek hafte baad follow-up',
      interimText: '',
    });
  });

  it('does not duplicate a re-emitted result index', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    engine.last().fireResult([['Saat mahine', true]]);
    expect(latest().finalText).toBe('Saat mahine');
    engine.last().fireResult([['Saat mahine', true], ['BP 130 by 90', true]]);
    expect(latest().finalText).toBe('Saat mahine BP 130 by 90');
  });

  it('keeps both occurrences when the same words are final in different results', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['haan', true], ['haan', true]]);
    expect(latest().finalText).toBe('haan haan');
  });

  it('replaces interim text with the final text and never copies interim into final', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['BP 130 by 90', false]]);
    expect(latest()).toMatchObject({ interimText: 'BP 130 by 90', finalText: '' });
    engine.last().fireResult([['BP 113 by 90', true]]);
    expect(latest()).toMatchObject({ interimText: '', finalText: 'BP 113 by 90' });
  });

  it('keeps interim text and empty final text when the session completes without a final', () => {
    const { engine, latest, begin, recognizer } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['', true]]);
    engine.last().fireResult([['', true], ['BP 13', false]]);
    recognizer.stop();
    engine.last().fireEnd();
    expect(latest()).toMatchObject({ status: 'completed', finalText: '', interimText: 'BP 13' });
  });

  it('ignores callbacks from an earlier run once a new run has started', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat', true]]);
    const staleResult = engine.last().onresult;
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    engine.last().fireResult([['BP', true]]);
    staleResult?.(resultEvent([['OLD', true]]));
    expect(latest().finalText).toBe('Saat BP');
  });
});

describe('browser recognizer: stop, cancel and restarts', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does not restart after an explicit stop', () => {
    const { engine, latest, begin, recognizer } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    recognizer.stop();
    expect(latest().status).toBe('stopping');
    engine.last().fireEnd();
    vi.advanceTimersByTime(5_000);
    expect(engine.instances).toHaveLength(1);
    expect(latest()).toMatchObject({ status: 'completed', endReason: 'stopped', finalText: 'Saat mahine' });
  });

  it('completes after the grace period when the browser never ends the run', () => {
    const { engine, latest, begin, recognizer } = setup();
    begin();
    engine.last().fireStart();
    recognizer.stop();
    vi.advanceTimersByTime(1_499);
    expect(latest().status).toBe('stopping');
    vi.advanceTimersByTime(1);
    expect(latest()).toMatchObject({ status: 'completed', endReason: 'stopped' });
    expect(engine.last().aborts).toBeGreaterThan(0);
    expect(recognizer.isActive()).toBe(false);
  });

  it('completes immediately when stopped between runs and never starts the pending run', () => {
    const { engine, latest, begin, recognizer } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    engine.last().fireEnd();
    recognizer.stop();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(1);
    expect(latest()).toMatchObject({ status: 'completed', endReason: 'stopped', finalText: 'Saat mahine' });
  });

  it('cancel silences every later browser callback and timer', () => {
    const { engine, updates, begin, latest, recognizer } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat', false]]);
    const run = engine.last();
    const late = { onresult: run.onresult, onend: run.onend, onerror: run.onerror };
    recognizer.cancel();
    expect(latest()).toMatchObject({ status: 'cancelled', endReason: 'cancelled' });
    expect(recognizer.isActive()).toBe(false);
    const countAtCancel = updates.length;

    late.onresult?.(resultEvent([['late', true]]));
    late.onerror?.({ error: 'network' });
    late.onend?.();
    vi.advanceTimersByTime(10_000);

    expect(updates).toHaveLength(countAtCancel);
    expect(engine.instances).toHaveLength(1);
    expect(run.aborts).toBe(1);
  });

  it('caps restarts at maxRestarts and stops with a recoverable restart-limit', () => {
    const { engine, latest, begin, endRun } = setup();
    begin();
    for (let i = 0; i < 10; i += 1) {
      engine.last().fireStart();
      endRun([['x', false]]);
    }
    expect(engine.instances).toHaveLength(11);
    expect(latest().status).toBe('connecting');

    engine.last().fireStart();
    endRun([['x', false]]);
    expect(engine.instances).toHaveLength(11);
    expect(latest()).toMatchObject({
      status: 'error',
      endReason: 'error',
      error: { code: 'restart-limit', recoverable: true },
      runCount: 11,
    });
  });

  it('stops with restart-limit after two consecutive immediate failures', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
    expect(latest().status).toBe('connecting');
    engine.last().fireStart();
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
    expect(latest()).toMatchObject({
      status: 'error', error: { code: 'restart-limit', recoverable: true }, runCount: 2,
    });
  });

  it('schedules one follow-up when an error is followed by end', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    engine.last().fireError('no-speech');
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
    expect(latest().status).toBe('connecting');
  });

  it('keeps the max-duration timer running across restarts and stops at 60 seconds', () => {
    const { engine, latest, begin, recognizer } = setup();
    begin();
    engine.last().fireStart();
    for (let elapsed = 2_000; elapsed <= 60_000; elapsed += 2_000) {
      vi.advanceTimersByTime(2_000);
      engine.last().fireResult([[`wah ${elapsed}`, false]]);
      if (elapsed % 10_000 === 0 && elapsed < 60_000) {
        engine.last().fireEnd();
        vi.advanceTimersByTime(0);
        engine.last().fireStart();
      }
    }
    expect(latest()).toMatchObject({ status: 'stopping', endReason: 'max-duration', runCount: 6 });
    vi.advanceTimersByTime(1_500);
    expect(latest()).toMatchObject({ status: 'completed', endReason: 'max-duration' });
    expect(recognizer.isActive()).toBe(false);
  });
});

describe('browser recognizer: timers and speech', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('ends with a recoverable no-speech error after 8 seconds of nothing', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    vi.advanceTimersByTime(7_999);
    expect(latest().status).toBe('listening');
    vi.advanceTimersByTime(1);
    expect(latest()).toMatchObject({
      status: 'error',
      endReason: 'no-speech',
      error: { code: 'no-speech', recoverable: true },
    });
    expect(engine.last().aborts).toBe(1);
  });

  it('stops for silence 3 seconds after the last result', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    vi.advanceTimersByTime(2_999);
    expect(latest().status).toBe('listening');
    vi.advanceTimersByTime(1);
    expect(latest()).toMatchObject({ status: 'stopping', endReason: 'silence' });
    expect(engine.last().stops).toBe(1);
    engine.last().fireEnd();
    expect(latest()).toMatchObject({ status: 'completed', endReason: 'silence', finalText: 'Saat mahine' });
  });

  it('does not stop for silence while speech is active', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireSpeechStart();
    vi.advanceTimersByTime(10_000);
    expect(latest().status).toBe('listening');
    engine.last().fireSpeechEnd();
    vi.advanceTimersByTime(2_999);
    expect(latest().status).toBe('listening');
    vi.advanceTimersByTime(1);
    expect(latest()).toMatchObject({ status: 'stopping', endReason: 'silence' });
  });

  it('toggles soundDetected from sound and speech events and resets it when the run ends', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    expect(latest().soundDetected).toBeNull();
    engine.last().fireSoundStart();
    expect(latest().soundDetected).toBe(true);
    engine.last().fireSoundEnd();
    expect(latest().soundDetected).toBe(false);
    engine.last().fireSpeechStart();
    expect(latest().soundDetected).toBe(true);
    engine.last().fireSpeechEnd();
    expect(latest().soundDetected).toBe(false);
    engine.last().fireSoundStart();
    expect(latest().soundDetected).toBe(true);

    vi.advanceTimersByTime(1_000);
    expect(latest().elapsedMs).toBe(1_000);
    engine.last().fireEnd();
    expect(latest()).toMatchObject({ status: 'listening', soundDetected: null });
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
  });
});

describe('browser recognizer: errors and connectivity', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('ends a not-allowed error without a restart and not recoverable', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireError('not-allowed');
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(1);
    expect(latest()).toMatchObject({ status: 'error', error: { code: 'not-allowed', recoverable: false } });
  });

  it('keeps final and interim text when a network error ends the session mid-recording', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true], ['BP 1', false]]);
    engine.last().fireError('network');
    expect(latest()).toMatchObject({
      status: 'error',
      error: { code: 'network', recoverable: true },
      finalText: 'Saat mahine',
      interimText: 'BP 1',
    });
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(1);
  });

  it('ends with recoverable offline and keeps text when connectivity drops mid-session', () => {
    const { engine, net, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    net.online = false;
    vi.advanceTimersByTime(1_000);
    expect(latest()).toMatchObject({
      status: 'error',
      error: { code: 'offline', recoverable: true },
      finalText: 'Saat mahine',
    });
    expect(engine.last().aborts).toBe(1);
    expect(engine.instances).toHaveLength(1);
  });
});

describe('browser recognizer: no-speech retry and interim recovery', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('allows one retry after browser no-speech, then ends with recoverable no-speech keeping text', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['Saat mahine', true]]);
    engine.last().fireError('no-speech');
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
    engine.last().fireStart();
    engine.last().fireError('no-speech');
    engine.last().fireEnd();
    vi.advanceTimersByTime(0);
    expect(engine.instances).toHaveLength(2);
    expect(latest()).toMatchObject({
      status: 'error',
      endReason: 'no-speech',
      error: { code: 'no-speech', recoverable: true },
      finalText: 'Saat mahine',
    });
  });

  it('an empty final does not wipe the current interim text', () => {
    const { engine, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['BP 130 by 90', false]]);
    engine.last().fireResult([['', true]]);
    expect(latest()).toMatchObject({ interimText: 'BP 130 by 90', finalText: '' });
  });

  it('an unfinalized interim survives a run end and reaches the terminal snapshot, not finalText', () => {
    const { engine, latest, begin, endRun, recognizer } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['BP 130 by 90', false]]);
    endRun();
    expect(latest()).toMatchObject({ status: 'connecting', interimText: '' });
    engine.last().fireStart();
    recognizer.stop();
    engine.last().fireEnd();
    expect(latest()).toMatchObject({ status: 'completed', interimText: 'BP 130 by 90', finalText: '' });
  });

  it('a non-empty final supersedes the pending interim at the same index of the same run', () => {
    const { engine, latest, begin, recognizer } = setup();
    begin();
    engine.last().fireStart();
    engine.last().fireResult([['BP 130 by 90', false]]);
    engine.last().fireResult([['BP 113 by 90', true]]);
    recognizer.stop();
    engine.last().fireEnd();
    expect(latest()).toMatchObject({ status: 'completed', interimText: '', finalText: 'BP 113 by 90' });
  });
});

describe('browser recognizer: consecutive no-speech and drop-time finals', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('counts only consecutive browser no-speech ends: speech between silent runs resets the retry', () => {
    const { engine, latest, begin, endRun } = setup();
    begin();
    engine.last().fireStart();
    endRun([['Saat mahine', true]]);
    engine.last().fireStart();
    engine.last().fireError('no-speech');
    endRun();
    engine.last().fireStart();
    endRun([['BP 130 by 90', true]]);
    engine.last().fireStart();
    engine.last().fireError('no-speech');
    endRun();
    expect(engine.instances).toHaveLength(5);
    expect(latest()).toMatchObject({ status: 'connecting', finalText: 'Saat mahine BP 130 by 90' });
  });

  it('keeps a final delivered as the connection drops in finalText and ends offline', () => {
    const { engine, net, latest, begin } = setup();
    begin();
    engine.last().fireStart();
    net.online = false;
    engine.last().fireResult([['BP 130 by 90', true]]);
    expect(latest()).toMatchObject({
      status: 'error',
      error: { code: 'offline', recoverable: true },
      finalText: 'BP 130 by 90',
    });
    expect(engine.instances).toHaveLength(1);
  });
});
