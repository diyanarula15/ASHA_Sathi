/**
 * Agent D (independent QA) adversarial suite for Phase 4 live browser voice.
 * Mocks ONLY the browser SpeechRecognition constructor and speechSynthesis (plus timers).
 * The real recognizer, VoiceCapture, visit controller, parser and confirmation engine run.
 * Tests named "DEFECT: [Sx] ..." encode the correct expectation and are expected to fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import type { VoiceCapture } from '../../src/features/voice/contracts';
import { createBrowserRecognizer } from '../../src/services/speech/recognition';
import type {
  BrowserRecognitionEventLike, BrowserRecognitionLike, BrowserRecognitionConstructor,
} from '../../src/services/speech/recognition';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import type { ConfirmationPrompt } from '../../src/domain/confirmation';
import type { TargetedParseOrigin } from '../../src/domain/engineContracts';
import type { Beneficiary } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { failureMessage } from '../../src/i18n/voice';

/* ---------------- Browser SpeechRecognition fake (the only mocked browser API) ---------------- */

type Seg = [text: string, isFinal: boolean];

function resultEvent(segments: readonly Seg[], resultIndex = 0): BrowserRecognitionEventLike {
  return {
    resultIndex,
    results: segments.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
  };
}

class FakeRecognition implements BrowserRecognitionLike {
  static created: FakeRecognition[] = [];
  static throwOnStart: Error | null = null;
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
  started = false;
  ended = false;
  starts = 0;
  stops = 0;
  aborts = 0;

  constructor() {
    FakeRecognition.created.push(this);
  }

  start(): void {
    this.starts += 1;
    if (FakeRecognition.throwOnStart) throw FakeRecognition.throwOnStart;
    this.started = true;
  }
  stop(): void { this.stops += 1; }
  abort(): void {
    this.aborts += 1;
    this.ended = true;
  }
  /** A browser run is live when it started and has neither ended nor been aborted. */
  get live(): boolean { return this.started && !this.ended; }

  fireStart(): void { this.onstart?.(); this.onaudiostart?.(); }
  fireSoundStart(): void { this.onsoundstart?.(); }
  fireSoundEnd(): void { this.onsoundend?.(); }
  fireSpeechStart(): void { this.onspeechstart?.(); }
  fireSpeechEnd(): void { this.onspeechend?.(); }
  fireResult(segments: readonly Seg[], resultIndex = 0): void { this.onresult?.(resultEvent(segments, resultIndex)); }
  fireError(error: string): void { this.onerror?.({ error }); }
  fireEnd(): void {
    this.ended = true;
    this.onend?.();
  }
  /** Handlers the browser still holds, captured so a late event can be delivered after detach. */
  handlers() {
    return { onresult: this.onresult, onerror: this.onerror, onend: this.onend };
  }
}

/** Delivers a late browser callback exactly as a browser still holding the old handler would. */
function lateResult(handler: FakeRecognition['onresult'], segments: readonly Seg[], resultIndex = 0): void {
  handler?.(resultEvent(segments, resultIndex));
}

/* ---------------- speechSynthesis fake (the only other mocked browser API) ---------------- */

function fakeSynthesis() {
  return {
    getVoices: (): [] => [],
    speak: vi.fn(() => new Promise<void>(() => undefined)),
    cancel: vi.fn((): void => undefined),
  };
}

const beneficiaries = createBeneficiaries(fixedClock);
const ben = (id: string): Beneficiary => beneficiaries.find((b) => b.id === id)!;
const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true,
};
const UNSUPPORTED: SpeechCapabilities = { ...SUPPORTED, recognition: 'unsupported', recognitionSupported: false };

function ids(prefix: string) {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

type HarnessOptions = { wireCancel?: boolean; online?: boolean; supported?: boolean };

/** The App wiring: controller.cancelSpeech stops capture and speech; voice.speak/start stop speech. */
function harness(options: HarnessOptions = {}) {
  const wireCancel = options.wireCancel ?? true;
  const net = { online: options.online ?? true };
  const speech = fakeSynthesis();
  const holder: { voice: VoiceCapture | null } = { voice: null };
  const controller: VisitController = createVisitController({
    clock: fixedClock,
    createId: ids('ctl'),
    cancelSpeech: () => {
      speech.cancel();
      if (wireCancel) holder.voice?.cancel();
    },
  });
  const voice = createVoiceCapture({
    recognizer: createBrowserRecognizer({ Recognition: FakeRecognition as unknown as BrowserRecognitionConstructor }),
    synthesis: speech as unknown as SpeechSynthesisProvider,
    controller,
    isOnline: () => net.online,
    capabilities: () => (options.supported === false ? UNSUPPORTED : SUPPORTED),
    createId: ids('rec'),
  });
  holder.voice = voice;
  return { voice, controller, speech, net };
}

type H = ReturnType<typeof harness>;

/** Drains promise continuations (the controller awaits the parser). Fake timers stay untouched. */
async function settle(): Promise<void> {
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
}

function run(): FakeRecognition {
  const last = FakeRecognition.created.at(-1);
  if (!last) throw new Error('no browser recognition instance was created');
  return last;
}

function openVisit(h: H, id = 'P01', consent: 'granted' | 'unknown' | 'declined' = 'granted') {
  expect(h.controller.start(ben(id), consent)).toBe(true);
  return h.controller.getSnapshot().context!;
}

/** The user taps stop while the browser run is live; the browser then delivers its end. */
function tapStopAndEnd(h: H): void {
  h.voice.stop();
  const last = run();
  if (last.live) last.fireEnd();
  vi.advanceTimersByTime(0);
}

/** One final utterance in the current live run, then the user taps stop. */
function finalThenStop(h: H, text: string): void {
  run().fireResult([[text, true]]);
  tapStopAndEnd(h);
}

/** A complete visit summary: start, speak, tap stop. */
async function summaryUtterance(h: H, text: string) {
  expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
  run().fireStart();
  finalThenStop(h, text);
  await settle();
}

/** Drives tap-confirmations and continues until `until` holds; throws instead of looping forever. */
function driveUntil(h: H, until: () => boolean): void {
  for (let i = 0; i < 20 && !until(); i += 1) {
    const snap = h.controller.getSnapshot();
    if (snap.phase === 'extracted') h.controller.continue(snap.context!);
    else if (snap.phase === 'confirming') h.controller.confirm({ ...engineOf(h).activePrompt!, response: 'haan' });
    else break;
  }
  if (!until()) throw new Error(`drive stopped in phase ${h.controller.getSnapshot().phase}`);
}

function bpOf(h: H) { return h.controller.getSnapshot().engine!.visit.bp; }
function engineOf(h: H) { return h.controller.getSnapshot().engine!; }
function originOf(h: H): TargetedParseOrigin {
  const active = engineOf(h).activeParseRequest;
  if (!active || active.kind !== 'targeted') throw new Error('no targeted parse request is active');
  return active.origin;
}

/** The active confirmation prompt after the extracted review moves to confirmation. */
function firstPrompt(h: H): ConfirmationPrompt {
  h.controller.continue(h.controller.getSnapshot().context!);
  const prompt = engineOf(h).activePrompt;
  if (!prompt) throw new Error('no confirmation prompt is active');
  return prompt;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.created = [];
  FakeRecognition.throwOnStart = null;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/* ============================ 1. Consent, permission, availability ============================ */

describe('P4 adversarial: consent, permission and availability', () => {
  it('P4-04 no consent: start refuses and the browser constructor is never called', () => {
    const h = harness();
    openVisit(h, 'P01', 'unknown');
    expect(h.voice.getState().availability).toBe('no-consent');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(FakeRecognition.created).toHaveLength(0);
  });

  it('P4-04b declined consent: start refuses with no constructor call', () => {
    const h = harness();
    openVisit(h, 'P01', 'declined');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(FakeRecognition.created).toHaveLength(0);
  });

  it('P4-05 not-allowed makes permission sticky: no second constructor call on a later start', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireError('not-allowed');
    vi.advanceTimersByTime(0);
    expect(h.voice.getState().availability).toBe('permission-denied');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(FakeRecognition.created).toHaveLength(1);
  });

  it('P4-05b audio-capture makes the microphone unavailable and refuses later starts', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireError('audio-capture');
    expect(h.voice.getState().availability).toBe('microphone-unavailable');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(FakeRecognition.created).toHaveLength(1);
  });

  it('P4-29 actual offline at start: refused before any browser constructor call', () => {
    const h = harness({ online: false });
    openVisit(h);
    expect(h.voice.getState().availability).toBe('offline');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(FakeRecognition.created).toHaveLength(0);
  });

  it('unsupported browser never constructs a recognizer and reports unsupported', () => {
    const h = harness({ supported: false });
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(FakeRecognition.created).toHaveLength(0);
    expect(h.voice.getState().availability).toBe('unsupported');
  });

  it('no path starts recognition without a tap: consent, visit open and time passing never record', () => {
    const h = harness();
    openVisit(h, 'P01', 'unknown');
    h.controller.consent('granted', h.controller.getSnapshot().context!);
    vi.advanceTimersByTime(60_000);
    expect(FakeRecognition.created).toHaveLength(0);
    expect(h.voice.getState().recording).toBeNull();
  });
});

/* ============================ 2. Event order: finals, interims, empties ============================ */

describe('P4 adversarial: final text, interim and empty-final ordering', () => {
  it('P4-06 a final visit summary reaches the parser and creates unconfirmed candidates only', async () => {
    const h = harness();
    openVisit(h);
    await summaryUtterance(h, PRIMARY_TRANSCRIPT);
    const snapshot = h.controller.getSnapshot();
    expect(snapshot.phase).toBe('extracted');
    expect(snapshot.engine!.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(snapshot.engine!.visit.bp.state).toBe('needs_confirmation');
    expect(snapshot.engine!.visit.bp.confirmedVersion).toBeNull();
    expect(snapshot.engine!.visit.monthsPregnant.value).toBe(7);
    expect(snapshot.engine!.visit.monthsPregnant.state).toBe('needs_confirmation');
  });

  it('P4-07 interim 130 then final 113: only the final is parsed and the candidate 113/90 is unconfirmed', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['BP 130 by 90', false]]);
    run().fireResult([['BP 113 by 90', true]]);
    tapStopAndEnd(h);
    await settle();
    expect(bpOf(h).value).toEqual({ systolic: 113, diastolic: 90 });
    expect(bpOf(h).state).toBe('needs_confirmation');
    expect(bpOf(h).confirmedVersion).toBeNull();
  });

  it('P4-08 empty final with no interim text: nothing is parsed, nothing is offered, one failure counted', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    finalThenStop(h, '');
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('ready');
    expect(h.controller.getSnapshot().engine!.visit.bp.value).toBeNull();
    expect(h.voice.getState().recoveredText).toBeNull();
    expect(h.voice.getState().failures).toBe(1);
  });

  it('FIXED (D6): I27 empty final after interim "BP 130 by 90" keeps the editable interim text', async () => {
    // Expected (testing guide I27): "empty final retains editable interim text but no extraction until explicit typed submit".
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['BP 130 by 90', false]]);
    run().fireResult([['', true]]);
    tapStopAndEnd(h);
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('ready');
    expect(h.voice.getState().recoveredText).toBe('BP 130 by 90');
  });

  it('a final result split across results in one event is appended in order, each once', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true], ['BP 130 by 90', true]], 0);
    run().fireResult([['Saat mahine', true], ['BP 130 by 90', true]], 0);
    tapStopAndEnd(h);
    await settle();
    expect(engineOf(h).visit.monthsPregnant.value).toBe(7);
    expect(engineOf(h).visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(h.voice.getState().recording?.finalText).toBe('Saat mahine BP 130 by 90');
  });

  it('identical words finalized in two browser runs are both kept (dedupe is by run and index, not text)', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['haan', true]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireResult([['haan', true]]);
    expect(h.voice.getState().recording?.finalText).toBe('haan haan');
  });
});

/* ============================ 3. Restarts, stop and caps ============================ */

describe('P4 adversarial: controlled restarts, stop and caps', () => {
  it('P4-09/10/11 four browser runs join into one transcript; a stop tapped during run 4 starts no fifth run', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();

    run().fireResult([['Saat mahine', true]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireResult([['BP 130 by 90', true]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireResult([['pairon mein halki soojan', true]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    expect(FakeRecognition.created).toHaveLength(4);

    // Run 4 is still live when the user taps stop; its last final arrives, then the browser ends.
    run().fireResult([['IFA de diya, ek hafte baad follow-up', true]]);
    h.voice.stop();
    run().fireEnd();
    vi.advanceTimersByTime(60_000);
    await settle();

    expect(FakeRecognition.created).toHaveLength(4);
    expect(h.voice.getState().recording).toMatchObject({ status: 'completed', runCount: 4 });
    expect(h.voice.getState().recording?.finalText).toBe(
      'Saat mahine BP 130 by 90 pairon mein halki soojan IFA de diya, ek hafte baad follow-up',
    );
    const snapshot = h.controller.getSnapshot();
    const visit = snapshot.engine!.visit;
    expect(snapshot.phase).toBe('extracted');
    expect(visit.monthsPregnant.value).toBe(7);
    expect(visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(visit.followUpDate.value).toBe('2026-12-04');
    expect(visit.medicinesGiven.value).not.toBeNull();
    expect(snapshot.review?.mode).toBe('provisional');
    expect(snapshot.review?.flags.map((flag) => flag.code)).toContain('BP_REVIEW');
    for (const field of ['bp', 'monthsPregnant', 'followUpDate'] as const) {
      expect(visit[field].confirmedVersion).toBeNull();
    }
    expect(snapshot.engine!.confirmationReceipts).toEqual({});
  });

  it('P4-12 stop between runs (restart pending) never starts the pending run', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireResult([['Saat mahine', true]]);
    run().fireEnd();
    h.voice.stop();
    vi.advanceTimersByTime(5_000);
    expect(FakeRecognition.created).toHaveLength(1);
    expect(h.voice.getState().recording).toMatchObject({ status: 'completed', endReason: 'stopped', finalText: 'Saat mahine' });
  });

  it('stop during an active run: the browser end that follows does not restart', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.voice.stop();
    run().fireEnd();
    vi.advanceTimersByTime(5_000);
    expect(FakeRecognition.created).toHaveLength(1);
    expect(h.voice.getState().recording?.status).toBe('completed');
  });

  it('P4-13 restarts cap at 10: the 11th browser end is a recoverable restart-limit error', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    for (let i = 0; i < 11; i += 1) {
      run().fireResult([[`w${i}`, true]]);
      run().fireEnd();
      vi.advanceTimersByTime(0);
    }
    expect(FakeRecognition.created).toHaveLength(11);
    expect(h.voice.getState().recording).toMatchObject({
      status: 'error', error: { code: 'restart-limit', recoverable: true },
    });
    vi.advanceTimersByTime(60_000);
    expect(FakeRecognition.created).toHaveLength(11);
  });

  it('P4-14 two consecutive immediate browser ends stop the session with restart-limit, no loop', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireStart();
    run().fireEnd();
    vi.advanceTimersByTime(10_000);
    expect(FakeRecognition.created).toHaveLength(2);
    expect(h.voice.getState().recording?.error?.code).toBe('restart-limit');
  });

  it('a fatal network error followed by end never starts a follow-up run', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireError('network');
    run().fireEnd();
    vi.advanceTimersByTime(5_000);
    expect(FakeRecognition.created).toHaveLength(1);
    expect(h.voice.getState().recording).toMatchObject({ status: 'error', error: { code: 'network', recoverable: true } });
  });

  it('a late browser end from a detached run never starts another run', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireResult([['Saat mahine', true]]);
    const first = run();
    const lateEnd = first.onend;
    first.fireEnd();
    vi.advanceTimersByTime(0);
    expect(FakeRecognition.created).toHaveLength(2);
    lateEnd?.();
    vi.advanceTimersByTime(0);
    expect(FakeRecognition.created).toHaveLength(2);
  });
});

/* ============================ 4. Timers ============================ */

describe('P4 adversarial: timers', () => {
  it('P4-15 no speech for 8 seconds ends with a recoverable no-speech error', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    vi.advanceTimersByTime(7_999);
    expect(h.voice.getState().recording?.status).not.toBe('error');
    vi.advanceTimersByTime(1);
    expect(h.voice.getState().recording).toMatchObject({ status: 'error', error: { code: 'no-speech', recoverable: true } });
  });

  it('P4-16 silence stops the session 3 seconds after the last result, not earlier', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true]]);
    vi.advanceTimersByTime(2_999);
    expect(h.voice.getState().recording?.status).toBe('listening');
    vi.advanceTimersByTime(1);
    expect(h.voice.getState().recording?.status).toBe('stopping');
    vi.advanceTimersByTime(1_500);
    await settle();
    expect(h.voice.getState().recording).toMatchObject({ status: 'completed', endReason: 'silence', finalText: 'Saat mahine' });
  });

  it('P4-17 a visit that keeps speaking stops at the 60 second maximum', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    for (let t = 0; t < 40; t += 1) {
      run().fireResult([[`w${t}`, false]]);
      vi.advanceTimersByTime(1_500);
    }
    expect(h.voice.getState().recording?.endReason).toBe('max-duration');
    vi.advanceTimersByTime(1_500);
    expect(h.voice.getState().recording).toMatchObject({ status: 'completed', endReason: 'max-duration' });
  });

  it('elapsed time advances with the session clock; sound is unknown until the browser reports it', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.voice.getState().recording?.soundDetected).toBeNull();
    vi.advanceTimersByTime(3_000);
    expect(h.voice.getState().recording?.elapsedMs).toBeGreaterThanOrEqual(3_000);
    run().fireSoundStart();
    expect(h.voice.getState().recording?.soundDetected).toBe(true);
    run().fireSoundEnd();
    expect(h.voice.getState().recording?.soundDetected).toBe(false);
  });
});

/* ============================ 5. Confirmation and correction ============================ */

describe('P4 adversarial: spoken confirmation and correction', () => {
  async function extractedBpAndFollowUp(h: H) {
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
  }

  it('P4-18 spoken haan confirms exactly the current field version', async () => {
    const h = harness();
    openVisit(h);
    await extractedBpAndFollowUp(h);
    const prompt = firstPrompt(h);
    expect(prompt.field).toBe('bp');
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    run().fireStart();
    finalThenStop(h, 'haan');
    await settle();
    const bp = bpOf(h);
    expect(bp.state).toBe('confirmed');
    expect(bp.confirmedVersion).toBe(bp.version);
    expect(engineOf(h).confirmationReceipts.bp).toMatchObject({ field: 'bp', version: bp.version });
  });

  it('P4-19 spoken nahin rejects the value and moves to a voice correction', async () => {
    const h = harness();
    openVisit(h);
    await extractedBpAndFollowUp(h);
    const prompt = firstPrompt(h);
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    run().fireStart();
    finalThenStop(h, 'nahin');
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('correcting');
    expect(h.controller.getSnapshot().editingField).toBe('bp');
    expect(bpOf(h).state).not.toBe('confirmed');
    expect(h.controller.getSnapshot().rejectedConfirmation).toBe(true);
  });

  it('P4-20 "haan nahi" confirms nothing and counts as a failed attempt', async () => {
    const h = harness();
    openVisit(h);
    await extractedBpAndFollowUp(h);
    const prompt = firstPrompt(h);
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    run().fireStart();
    finalThenStop(h, 'haan nahi');
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(bpOf(h).state).toBe('needs_confirmation');
    expect(h.voice.getState().failures).toBe(1);
  });

  it('P4-21 an old prompt answer delivered after the prompt moved on is rejected by the domain', async () => {
    const h = harness({ wireCancel: false });
    openVisit(h);
    await extractedBpAndFollowUp(h);
    const bpPrompt = firstPrompt(h);
    expect(h.voice.start({ kind: 'confirmation', prompt: bpPrompt })).toBe(true);
    // A tap confirms BP while the BP recording is still open (no cancel wiring in this harness).
    expect(h.controller.confirm({ ...bpPrompt, response: 'haan' })).toBe(true);
    const nextPrompt = engineOf(h).activePrompt!;
    expect(nextPrompt.field).not.toBe('bp');
    finalThenStop(h, 'haan');
    await settle();
    expect(engineOf(h).visit[nextPrompt.field].confirmedVersion).toBeNull();
    expect(engineOf(h).activePrompt?.promptId).toBe(nextPrompt.promptId);
  });

  it('P4-22 a spoken missing-field answer updates only that field', async () => {
    const h = harness();
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    driveUntil(h, () => h.controller.getSnapshot().phase === 'asking_missing');
    const before = { bp: engineOf(h).visit.bp, followUp: engineOf(h).visit.followUpDate };
    expect(originOf(h).field).toBe('monthsPregnant');
    expect(h.voice.start({ kind: 'field_answer', origin: originOf(h) })).toBe(true);
    run().fireStart();
    finalThenStop(h, 'Saat mahine');
    await settle();
    expect(engineOf(h).visit.monthsPregnant.value).toBe(7);
    expect(engineOf(h).visit.bp.version).toBe(before.bp.version);
    expect(engineOf(h).visit.bp.state).toBe(before.bp.state);
    expect(engineOf(h).visit.followUpDate.version).toBe(before.followUp.version);
  });

  it('P4-23 two failed field attempts send the controller to manual_field_entry', async () => {
    const h = harness();
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    driveUntil(h, () => h.controller.getSnapshot().phase === 'asking_missing');
    expect(h.voice.start({ kind: 'field_answer', origin: originOf(h) })).toBe(true);
    run().fireStart();
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().failures).toBe(1);
    expect(h.controller.getSnapshot().phase).toBe('asking_missing');
    expect(h.voice.start({ kind: 'field_answer', origin: originOf(h) })).toBe(true);
    run().fireStart();
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().failures).toBe(2);
    expect(h.controller.getSnapshot().phase).toBe('manual_field_entry');
  });

  it('a tap that confirms while a voice recording is open cancels the recording (late answer is dropped)', async () => {
    const h = harness();
    openVisit(h);
    await extractedBpAndFollowUp(h);
    const prompt = firstPrompt(h);
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    const handlers = run().handlers();
    h.controller.confirm({ ...prompt, response: 'haan' });
    expect(h.voice.getState().recording?.status).toBe('cancelled');
    lateResult(handlers.onresult, [['nahin', true]]);
    expect(bpOf(h).state).toBe('confirmed');
  });
});

/* ============================ 6. TTS exclusion and self-recognition ============================ */

describe('P4 adversarial: microphone and speech output exclusion', () => {
  it('P4-24 the app prompt recognized back as the answer confirms nothing', async () => {
    const h = harness();
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    const prompt = firstPrompt(h);
    // The app speaks the prompt, then the user presses the mic while it is still speaking.
    void h.voice.speak({ sessionId: prompt.sessionId, language: 'hi-IN', text: 'BP एक सौ तीस बाय नब्बे। सही है?' });
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    expect(h.speech.cancel).toHaveBeenCalled();
    run().fireStart();
    finalThenStop(h, 'BP एक सौ तीस बाय नब्बे। सही है?');
    await settle();
    expect(bpOf(h).state).toBe('needs_confirmation');
    expect(h.controller.getSnapshot().phase).toBe('confirming');
    expect(h.voice.getState().failures).toBe(1);
  });

  it('speak() stops an active recording before the prompt is handed to synthesis', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const first = run();
    void h.voice.speak({ sessionId: 's', language: 'hi-IN', text: 'सवाल' });
    expect(first.live).toBe(false);
    expect(h.voice.getState().recording?.status).toBe('cancelled');
    expect(h.speech.speak).toHaveBeenCalledTimes(1);
  });
});

/* ============================ 7. Navigation, discard, reset, late and stale events ============================ */

describe('P4 adversarial: navigation, discard, reset and late events', () => {
  it('P4-25 discard during capture aborts the browser run, clears timers and drops late results', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const handlers = run().handlers();
    run().fireResult([['Saat mahine', true]]);
    h.controller.discard();
    expect(run().aborts).toBeGreaterThanOrEqual(1);
    expect(run().live).toBe(false);
    vi.advanceTimersByTime(120_000);
    lateResult(handlers.onresult, [['BP 130 by 90', true]]);
    handlers.onend?.();
    await settle();
    expect(FakeRecognition.created).toHaveLength(1);
    expect(h.controller.getSnapshot().engine).toBeNull();
    expect(h.voice.getState().recording?.status).toBe('cancelled');
  });

  it('P4-26 P01 recording, discard, start P05, late P01 final leaves P05 unchanged', async () => {
    const h = harness();
    openVisit(h, 'P01');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const p01 = run().handlers();
    h.controller.discard();
    openVisit(h, 'P05');
    const p05Before = JSON.stringify(engineOf(h).visit);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    lateResult(p01.onresult, [[PRIMARY_TRANSCRIPT, true]]);
    p01.onend?.();
    await settle();
    expect(JSON.stringify(engineOf(h).visit)).toBe(p05Before);
    expect(h.controller.getSnapshot().context?.beneficiaryId).toBe('P05');
    expect(h.voice.getState().recording?.status).toBe('listening');
  });

  it('P4-27 BP edited to 120/80 during a summary recording: late "BP 130 by 90" leaves 120/80 (cancel wired)', async () => {
    const h = harness();
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, Saat mahine.');
    driveUntil(h, () => h.controller.getSnapshot().phase !== 'confirming');
    h.controller.returnToCapture(h.controller.getSnapshot().context!);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    const late = run().handlers();
    expect(h.controller.editField('bp', h.controller.getSnapshot().context!)).toBe(true);
    await h.controller.submitCorrection('BP 120 by 80', 'typed', originOf(h));
    lateResult(late.onresult, [['BP 130 by 90', true]]);
    late.onend?.();
    await settle();
    expect(bpOf(h).value).toEqual({ systolic: 120, diastolic: 80 });
  });

  it('P4-27b with cancel not wired, a late summary still cannot overwrite BP 120/80 (domain protection)', async () => {
    const h = harness({ wireCancel: false });
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, Saat mahine.');
    driveUntil(h, () => h.controller.getSnapshot().phase !== 'confirming');
    h.controller.returnToCapture(h.controller.getSnapshot().context!);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    const late = run().handlers();
    expect(h.controller.editField('bp', h.controller.getSnapshot().context!)).toBe(true);
    await h.controller.submitCorrection('BP 120 by 80', 'typed', originOf(h));
    lateResult(late.onresult, [['BP 130 by 90', true]]);
    late.onend?.();
    await settle();
    expect(bpOf(h).value).toEqual({ systolic: 120, diastolic: 80 });
  });

  it('confirmation race: BP recording for 130/90 prompt, BP edited to 120/80, late "haan" never confirms 120/80', async () => {
    const h = harness({ wireCancel: false });
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    const prompt = firstPrompt(h);
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    run().fireStart();
    const late = run().handlers();
    h.controller.editField('bp', h.controller.getSnapshot().context!);
    await h.controller.submitCorrection('BP 120 by 80', 'typed', originOf(h));
    expect(engineOf(h).visit.bp.state).toBe('needs_confirmation');
    lateResult(late.onresult, [['haan', true]]);
    late.onend?.();
    await settle();
    expect(bpOf(h).value).toEqual({ systolic: 120, diastolic: 80 });
    expect(bpOf(h).state).toBe('needs_confirmation');
    expect(bpOf(h).confirmedVersion).toBeNull();
  });

  it('P4-28 a network error mid-capture keeps the recognized text offered, parses nothing, and claims no browser input', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true]]);
    run().fireResult([['BP 130 by', false]]);
    run().fireError('network');
    await settle();
    expect(h.voice.getState().recoveredText).toContain('Saat mahine');
    expect(h.controller.getSnapshot().phase).toBe('ready');
    expect(bpOf(h).value).toBeNull();
    expect(h.controller.getSnapshot().inputMode).not.toBe('browser');
  });

  it('P4-30 consent revoked mid-recording aborts the browser run immediately', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireResult([['Saat mahine', true]]);
    h.controller.revokeConsent();
    expect(run().live).toBe(false);
    expect(run().aborts).toBeGreaterThanOrEqual(1);
    expect(h.voice.getState().recording?.status).toBe('cancelled');
    expect(h.voice.getState().availability).toBe('no-consent');
  });

  it('simulated offline toggled during recording stops the browser run on the next tick', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    h.net.online = false;
    vi.advanceTimersByTime(1_000);
    expect(h.voice.getState().recording).toMatchObject({ status: 'error', error: { code: 'offline' } });
    expect(run().live).toBe(false);
    expect(FakeRecognition.created).toHaveLength(1);
  });

  it('P4-31 reset during recognition: stale events are rejected and no visit is created', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const stale = run().handlers();
    h.controller.reset();
    lateResult(stale.onresult, [[PRIMARY_TRANSCRIPT, true]]);
    stale.onend?.();
    vi.advanceTimersByTime(60_000);
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('idle');
    expect(h.controller.getSnapshot().engine).toBeNull();
    expect(FakeRecognition.created).toHaveLength(1);
  });

  it('P4-35 rapid start, start, stop, start taps never leave two live recognizer instances', () => {
    const h = harness();
    openVisit(h);
    const liveCount = () => FakeRecognition.created.filter((item) => item.live).length;
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(liveCount()).toBe(1);
    h.voice.stop();
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(false);
    expect(liveCount()).toBe(1);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    expect(liveCount()).toBe(0);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(liveCount()).toBe(1);
    expect(FakeRecognition.created).toHaveLength(2);
  });

  it('cancel then a late final from the cancelled run never reaches the parser', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const cancelled = run().handlers();
    h.voice.cancel();
    lateResult(cancelled.onresult, [[PRIMARY_TRANSCRIPT, true]]);
    await settle();
    expect(bpOf(h).value).toBeNull();
    expect(h.controller.getSnapshot().phase).toBe('ready');
  });

  it('a restart timer from a cancelled session never starts a run in the next session', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireResult([['Saat mahine', true]]);
    run().fireEnd();
    h.voice.cancel();
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    vi.advanceTimersByTime(0);
    expect(FakeRecognition.created).toHaveLength(2);
  });
});

/* ============================ 7b. Network loss keeps the heard text ============================ */

describe('P4 adversarial: network loss mid-recording', () => {
  it('recognizer-detected offline (tick) keeps the heard text recoverable', () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true]]);
    run().fireResult([['BP 130 by', false]]);
    h.net.online = false;
    vi.advanceTimersByTime(1_000);
    expect(h.voice.getState().recoveredText).toContain('Saat mahine');
    expect(h.controller.getSnapshot().phase).toBe('ready');
  });

  it('FIXED (D1): network lost mid-recording keeps the heard text for typed recovery (App cancels via voice.cancel)', () => {
    // App.tsx:76 calls voice.cancel() as soon as the browser reports offline. The failure route says
    // "retain interim text in editable typed box" (docs/05 section 4; docs/03 I27); the text must survive the cancel.
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true]]);
    run().fireResult([['BP 130 by', false]]);
    h.voice.cancel();
    expect(h.voice.getState().recoveredText).toContain('Saat mahine');
    expect(h.controller.getSnapshot().phase).toBe('ready');
  });
});


/* ============================ 11. Round 2 probes (Agent D) ============================ */

describe('Round 2 probes: pending interim, cancel recovery, no-speech counting, offline', () => {
  it('FIXED (N1): [S1] a no-speech end after speech was heard still uses the single retry (four-run pause scenario)', () => {
    // TRD §5 one-retry rule should apply to consecutive silent runs; speech between them must reset it.
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireStart();
    run().fireError('no-speech');
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireStart();
    run().fireResult([['BP 130 by 90', true]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireStart();
    run().fireError('no-speech');
    run().fireEnd();
    vi.advanceTimersByTime(0);
    expect(h.voice.getState().recording?.status).toBe('connecting');
    expect(FakeRecognition.created).toHaveLength(5);
  });

  it('a run ending with only interim text never puts it into finalText or the parser', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['BP 130 by 90', false]]);
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireResult([['Saat mahine', true]]);
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().recording?.finalText).toBe('Saat mahine');
    expect(h.voice.getState().recoveredText).toBe('Saat mahine BP 130 by 90');
    expect(engineOf(h).visit.monthsPregnant.value).toBeNull();
    expect(bpOf(h).value).toBeNull();
  });

  it('a recording stopped with only interim text parses nothing and offers the interim text', async () => {
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['BP 130 by 90', false]]);
    tapStopAndEnd(h);
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('ready');
    expect(h.voice.getState().recoveredText).toBe('BP 130 by 90');
    expect(h.voice.getState().recording?.finalText).toBe('');
  });

  it('recovered text from a cancelled P01 recording is never offered or submitted for P05', async () => {
    const h = harness();
    openVisit(h, 'P01');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['BP 150 by 100', false]]);
    h.voice.cancel();
    await settle();
    expect(bpOf(h).value).toBeNull();
    expect(h.controller.getSnapshot().phase).toBe('ready');
    h.controller.discard();
    openVisit(h, 'P05');
    expect(h.voice.getState().recoveredText).toBeNull();
    expect(bpOf(h).value).toBeNull();
  });

  it('FIXED (N2): [S2] a final delivered as the connection drops is kept for typed recovery, not silently lost', () => {
    // A final the browser delivers after the connection drops is rejected by acceptRunEvent before it is recorded.
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    h.net.online = false;
    run().fireResult([['BP 130 by 90', true]]);
    vi.advanceTimersByTime(1_000);
    expect(h.voice.getState().recording?.status).toBe('error');
    expect(h.voice.getState().recoveredText).toContain('BP 130 by 90');
  });

  it('observation: a stop completed by the grace timer after the drop (before the next tick) still submits the heard final text', async () => {
    // Recorded behaviour: the grace finish (recognition.ts requestStop) and settle do not check connectivity,
    // so text heard before the drop is submitted as already-recognized browser text. Consent still gates it.
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireResult([['Saat mahine', true]]);
    h.voice.stop();
    vi.advanceTimersByTime(1_200);
    h.net.online = false;
    vi.advanceTimersByTime(300);
    await settle();
    expect(h.controller.getSnapshot().engine?.visit.monthsPregnant.value).toBe(7);
  });
});

/* ============================ 8. Cross-patient isolation ============================ */

describe('P4 adversarial: cross-patient isolation', () => {
  it('a P01 late result after switching to P05 through discard never mutates P05 BP', async () => {
    const h = harness();
    openVisit(h, 'P01');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    const old = run().handlers();
    h.controller.discard();
    openVisit(h, 'P05');
    lateResult(old.onresult, [['BP 150 by 100', true]]);
    old.onend?.();
    await settle();
    expect(bpOf(h).value).toBeNull();
    expect(engineOf(h).visit.beneficiaryId).toBe('P05');
  });
});

/* ============================ 9. Failure counting and copy ============================ */

describe('P4 adversarial: failure counting and messages', () => {
  it('FIXED (D3): not-allowed status copy does not tell the user to retry a mic that is disabled', () => {
    // I25: "no retry loop". After not-allowed the mic is disabled; the status line must not say "try again".
    expect(failureMessage('not-allowed')).not.toContain('फिर कोशिश करें');
  });

  it('a field answer starts from zero failures for a new patient after a summary (target changes reset the count)', async () => {
    const h = harness();
    openVisit(h, 'P01');
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    driveUntil(h, () => h.controller.getSnapshot().phase === 'asking_missing');
    expect(h.voice.start({ kind: 'field_answer', origin: originOf(h) })).toBe(true);
    run().fireStart();
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().failures).toBe(1);
    h.controller.discard();

    openVisit(h, 'P05');
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    driveUntil(h, () => h.controller.getSnapshot().phase === 'asking_missing');
    expect(h.voice.start({ kind: 'field_answer', origin: originOf(h) })).toBe(true);
    run().fireStart();
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().failures).toBe(1);
    expect(h.controller.getSnapshot().phase).toBe('asking_missing');
  });

  it('FIXED (D4): a failed visit-summary attempt for one patient does not count against the next patient', async () => {
    // The summary target is constant ("visit_summary"), so the count carries over from P01 into P05.
    const h = harness();
    openVisit(h, 'P01');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().failures).toBe(1);
    h.controller.discard();

    openVisit(h, 'P05');
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    tapStopAndEnd(h);
    await settle();
    expect(h.voice.getState().failures).toBe(1);
  });

  it('FIXED (D5): TRD §5: no-speech gets one retry, then manual; a second no-speech end must not restart again', () => {
    // TRD §5: "`no-speech` → one retry then manual". The recognizer keeps restarting until the 8 s timeout.
    const h = harness();
    openVisit(h);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    run().fireStart();
    run().fireError('no-speech');
    run().fireEnd();
    vi.advanceTimersByTime(0);
    run().fireStart();
    run().fireError('no-speech');
    run().fireEnd();
    vi.advanceTimersByTime(0);
    expect(FakeRecognition.created).toHaveLength(2);
    expect(h.voice.getState().recording).toMatchObject({ status: 'error', error: { code: 'no-speech', recoverable: true } });
  });
});

/* ============================ 10. FR-09 correction path ============================ */

describe('P4 adversarial: voice correction after a rejected read-back (FR-09)', () => {
  it('an invalid spoken BP correction after a rejected read-back goes to manual entry, not another voice retry', async () => {
    const h = harness();
    openVisit(h);
    await summaryUtterance(h, 'BP 130 by 90, ek hafte baad follow-up.');
    const prompt = firstPrompt(h);
    expect(h.voice.start({ kind: 'confirmation', prompt })).toBe(true);
    run().fireStart();
    finalThenStop(h, 'nahin');
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('correcting');
    expect(h.voice.start({ kind: 'field_answer', origin: originOf(h) })).toBe(true);
    run().fireStart();
    finalThenStop(h, 'BP 13 by 90');
    await settle();
    expect(h.controller.getSnapshot().phase).toBe('manual_field_entry');
  });
});
