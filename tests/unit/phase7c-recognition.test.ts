import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserRecognizer } from '../../src/services/speech/recognition';
import type {
  BrowserRecognitionEventLike, BrowserRecognitionLike,
} from '../../src/services/speech/recognition';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';

type Result = { isFinal: boolean; texts: readonly string[] };

function resultEvent(results: readonly Result[]): BrowserRecognitionEventLike {
  return {
    resultIndex: 0,
    results: results.map(({ isFinal, texts }) => Object.assign(
      texts.map((transcript) => ({ transcript })),
      { isFinal },
    )),
  };
}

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
  aborts = 0;

  start(): void { this.starts += 1; }
  stop(): void { /* the test drives end explicitly */ }
  abort(): void { this.aborts += 1; }
  fireResult(results: readonly Result[]): void { this.onresult?.(resultEvent(results)); }
  fireError(error: string): void { this.onerror?.({ error }); }
  fireEnd(): void { this.onend?.(); }
}

type PhraseMode = 'absent' | 'accepted' | 'setter-throws';

function fakeEngine(phraseMode: PhraseMode = 'absent') {
  const instances: FakeRun[] = [];
  let phraseAssignments = 0;
  class Recognition extends FakeRun {
    constructor() {
      super();
      if (phraseMode !== 'absent') {
        Object.defineProperty(this, 'phrases', {
          configurable: true,
          get: () => [],
          set: () => {
            phraseAssignments += 1;
            if (phraseMode === 'setter-throws') throw new Error('phrases unsupported');
          },
        });
      }
      instances.push(this);
    }
  }
  return {
    Recognition,
    instances,
    phraseAssignments: () => phraseAssignments,
    last: (): FakeRun => {
      const run = instances.at(-1);
      if (!run) throw new Error('no browser run was created');
      return run;
    },
  };
}

function setup(phraseMode: PhraseMode = 'absent') {
  vi.useFakeTimers();
  const engine = fakeEngine(phraseMode);
  class Phrase {
    constructor(readonly phrase: string, readonly boost: number) { /* no browser service */ }
  }
  vi.stubGlobal('window', phraseMode === 'absent' ? {} : { SpeechRecognitionPhrase: Phrase });
  const updates: RecordingSnapshot[] = [];
  const recognizer = createBrowserRecognizer({ Recognition: engine.Recognition });
  const begin = (): boolean => recognizer.start(
    { recordingId: 'phase7c', isOnline: () => true },
    (snapshot) => updates.push(snapshot),
  );
  const latest = (): RecordingSnapshot => {
    const snapshot = updates.at(-1);
    if (!snapshot) throw new Error('no snapshot was emitted');
    return snapshot;
  };
  return { engine, updates, recognizer, begin, latest };
}

describe('Phase 7C optional recognition phrases and alternatives', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts normally when phrase APIs are absent and requests up to three alternatives', () => {
    const { engine, begin, recognizer } = setup('absent');

    expect(begin()).toBe(true);
    expect(engine.instances).toHaveLength(1);
    expect(engine.last()).toMatchObject({
      lang: 'hi-IN', interimResults: true, continuous: false, maxAlternatives: 3, starts: 1,
    });
    expect(engine.phraseAssignments()).toBe(0);
    recognizer.cancel();
  });

  it('starts normally when the optional phrases setter throws', () => {
    const { engine, begin, recognizer } = setup('setter-throws');

    expect(begin()).toBe(true);
    expect(engine.instances).toHaveLength(1);
    expect(engine.last().starts).toBe(1);
    expect(engine.phraseAssignments()).toBe(1);
    recognizer.cancel();
  });

  it('retries once without hints, preserves accepted text, and ignores late callbacks from the first run', () => {
    const { engine, begin, latest, recognizer } = setup('accepted');

    expect(begin()).toBe(true);
    const hintedRun = engine.last();
    hintedRun.fireResult([{ isFinal: true, texts: ['BP 180/120', 'BP 120/80'] }]);
    const staleResult = hintedRun.onresult;
    hintedRun.fireError('phrases-not-supported');
    vi.advanceTimersByTime(0);

    expect(engine.instances).toHaveLength(2);
    expect(engine.phraseAssignments()).toBe(1);
    expect(engine.last().starts).toBe(1);
    expect(latest().finalText).toBe('BP 180/120');
    staleResult?.(resultEvent([{ isFinal: true, texts: ['stale duplicate'] }]));
    expect(latest().finalText).toBe('BP 180/120');

    engine.last().fireResult([{ isFinal: true, texts: ['BP 130/90'] }]);
    expect(latest().finalText).toBe('BP 180/120 BP 130/90');
    expect(latest().alternatives).toEqual([
      { run: 1, resultIndex: 0, texts: ['BP 180/120', 'BP 120/80'] },
      { run: 2, resultIndex: 0, texts: ['BP 130/90'] },
    ]);
    recognizer.cancel();
  });

  it('keeps provider rank instead of choosing a clinically plausible lower-ranked alternative', () => {
    const { engine, begin, latest, recognizer } = setup('absent');
    expect(begin()).toBe(true);

    engine.last().fireResult([{ isFinal: true, texts: [
      'BP 13/90', 'BP 120/80', 'BP 130/90', 'BP 110/70',
    ] }]);

    expect(engine.last().maxAlternatives).toBe(3);
    expect(latest().finalText).toBe('BP 13/90');
    expect(latest().alternatives?.[0]?.texts).toEqual(['BP 13/90', 'BP 120/80', 'BP 130/90']);
    recognizer.cancel();
  });

  it('keeps interim text separate from final text and stores alternatives only for finalized results', () => {
    const { engine, begin, latest, recognizer } = setup('absent');
    expect(begin()).toBe(true);

    engine.last().fireResult([{ isFinal: false, texts: ['temporary BP 180/120'] }]);
    expect(latest()).toMatchObject({ finalText: '', interimText: 'temporary BP 180/120', alternatives: [] });

    engine.last().fireResult([{ isFinal: true, texts: ['BP 120/80', 'BP 180/120'] }]);
    expect(latest()).toMatchObject({ finalText: 'BP 120/80', interimText: '' });
    expect(latest().alternatives).toEqual([
      { run: 1, resultIndex: 0, texts: ['BP 120/80', 'BP 180/120'] },
    ]);
    recognizer.stop();
    engine.last().fireEnd();
    expect(latest().status).toBe('completed');
  });
});
