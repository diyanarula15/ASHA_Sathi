import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import type { ParseContext } from '../../src/domain/engineContracts';
import { parseVisit } from '../../src/domain/parser/parseVisit';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import {
  applyMedicalPhrases,
  MEDICAL_PHRASES,
  MEDICAL_PHRASES_BY_CONTEXT,
} from '../../src/services/speech/context';
import type { RecordingSnapshot } from '../../src/services/speech/contracts';
import {
  createBrowserRecognizer,
  type BrowserRecognitionErrorEventLike,
  type BrowserRecognitionEventLike,
  type BrowserRecognitionLike,
} from '../../src/services/speech/recognition';

const beneficiary = createBeneficiaries(fixedClock)[0]!;
const draft = {
  ...createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'speech-opt-draft' }),
  visitDate: '2026-11-28',
};
const context: ParseContext = { draft, source: 'browser' };
const parse = (text: string) => parseVisit(text, context);

describe('Unpunctuated Hindi speech parser & spoken aliases', () => {
  it('parses the observed corrupted unpunctuated transcript without swallowing tail clauses or inventing clinical facts', () => {
    const transcript = 'सात महीने की गर्भवती है भी एक 130 बनाए परियों में हल्की सूजन है फ़ा दे दिया है एक हफ़्ते बाद अप करना है';
    const result = parse(transcript);

    expect(result.fields.monthsPregnant).toMatchObject({
      value: 7,
      state: 'needs_confirmation',
    });
    expect(result.fields.bp.state).toBe('missing');
    expect(result.fields.bp.value).toBeNull();
    expect(result.fields.symptoms).toMatchObject({
      value: ['swelling'],
      state: 'needs_confirmation',
      evidence: ['सूजन है'],
    });
    const symptomSpans = result.evidenceSpans.filter((span) => span.field === 'symptoms');
    expect(symptomSpans).toHaveLength(1);
    expect(symptomSpans[0]!.text).toBe('सूजन है');
    expect(transcript.slice(symptomSpans[0]!.start, symptomSpans[0]!.end)).toBe(symptomSpans[0]!.text);

    expect(result.fields.medicinesGiven.state).toBe('missing');
    expect(result.fields.followUpDate.state).toBe('missing');
    expect(result.notes).toContain('फ़ा दे दिया है');
    expect(result.notes).toContain('एक हफ़्ते बाद अप करना है');
  });

  it('parses natural full Hindi phrasing cleanly across all five clinical fields', () => {
    const transcript = 'सात महीने की गर्भवती है, ब्लड प्रेशर एक सौ तीस बाय नब्बे है, पैरों में हल्की सूजन है, आयरन की गोली दे दी है, एक हफ़्ते बाद अगली जाँच है';
    const result = parse(transcript);

    expect(result.fields.bp).toMatchObject({
      value: { systolic: 130, diastolic: 90 },
      state: 'needs_confirmation',
    });
    expect(result.fields.monthsPregnant).toMatchObject({
      value: 7,
      state: 'needs_confirmation',
    });
    expect(result.fields.symptoms).toMatchObject({
      value: ['swelling'],
      state: 'needs_confirmation',
    });
    expect(result.fields.medicinesGiven).toMatchObject({
      value: ['IFA'],
      state: 'needs_confirmation',
    });
    expect(result.fields.followUpDate).toMatchObject({
      value: '2026-12-05',
      state: 'needs_confirmation',
    });
    for (const span of result.evidenceSpans) {
      expect(transcript.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it('preserves historical-plus-current, question, and past-tense medicine guards against premature predicate cuts', () => {
    const continued = parse('बुखार था पहले अब भी है');
    expect(continued.fields.symptoms).toMatchObject({
      value: ['fever'],
      state: 'needs_confirmation',
    });

    const question = parse('सूजन है या नहीं');
    expect(question.fields.symptoms.state).toBe('ambiguous');
    expect(question.fields.symptoms.value).toBeNull();

    const questionKi = parse('सूजन है कि नहीं है');
    expect(questionKi.fields.symptoms.state).toBe('ambiguous');
    expect(questionKi.fields.symptoms.value).toBeNull();

    const pastAdmin = parse('IFA दिया था');
    expect(pastAdmin.fields.medicinesGiven).toMatchObject({
      value: ['IFA'],
      state: 'needs_confirmation',
    });
  });

  it('supports natural spoken TT and follow-up aliases without adding unsafe short syllables', () => {
    const tt = parse('टीटी का टीका लगा दिया है');
    expect(tt.fields.medicinesGiven).toMatchObject({
      value: ['TT'],
      state: 'needs_confirmation',
    });

    const followUp = parse('चेकअप करना है दो हफ्ते बाद अगली जाँच');
    expect(followUp.fields.followUpDate).toMatchObject({
      value: '2026-12-12',
      state: 'needs_confirmation',
    });

    const iron = parse('आयरन की गोलियां दे दी हैं');
    expect(iron.fields.medicinesGiven).toMatchObject({
      value: ['IFA'],
      state: 'needs_confirmation',
    });

    const liveWhisperOut = parse('सात महीने की गर्भवती है बीपी एक सौ तीस बाए नब्बे है पैरों में हल्की सूजन है आई एफ ए दे दिया है एक हफ्ते बाद फॉलो अप करना है');
    expect(liveWhisperOut.fields.bp).toMatchObject({
      value: { systolic: 130, diastolic: 90 },
      state: 'needs_confirmation',
    });
    expect(liveWhisperOut.fields.monthsPregnant.value).toBe(7);
    expect(liveWhisperOut.fields.symptoms.value).toEqual(['swelling']);
    expect(liveWhisperOut.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(liveWhisperOut.fields.followUpDate.value).toBe('2026-12-05');
  });
});

describe('Context-aware medical phrase biasing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retains MEDICAL_PHRASES and provides boosted context lists for every clinical context', () => {
    expect(MEDICAL_PHRASES.length).toBeGreaterThan(0);
    for (const key of ['visit_summary', 'confirmation', 'bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven']) {
      expect(MEDICAL_PHRASES_BY_CONTEXT[key]?.length).toBeGreaterThan(0);
      for (const item of MEDICAL_PHRASES_BY_CONTEXT[key]!) {
        expect(item.boost).toBeGreaterThanOrEqual(5);
        expect(item.boost).toBeLessThanOrEqual(7);
      }
    }
  });

  it('applies context-specific boosted phrases and falls back to visit_summary safely', () => {
    const constructed: Array<{ phrase: string; boost: number }> = [];
    class FakePhrase {
      constructor(readonly phrase: string, readonly boost: number) {
        constructed.push({ phrase, boost });
      }
    }
    vi.stubGlobal('window', { SpeechRecognitionPhrase: FakePhrase });

    const rec = { phrases: [] as unknown[] };
    expect(applyMedicalPhrases(rec, 'confirmation')).toBe(true);
    expect(constructed).toEqual(MEDICAL_PHRASES_BY_CONTEXT.confirmation);

    constructed.length = 0;
    expect(applyMedicalPhrases(rec, 'unknown_context')).toBe(true);
    expect(constructed).toEqual(MEDICAL_PHRASES_BY_CONTEXT.visit_summary);
  });

  it('never throws when SpeechRecognitionPhrase is missing or setter rejects', () => {
    vi.stubGlobal('window', {});
    expect(applyMedicalPhrases({ phrases: [] }, 'bp')).toBe(false);

    class ThrowingPhrase {
      constructor() {
        throw new Error('unsupported phrase');
      }
    }
    vi.stubGlobal('window', { SpeechRecognitionPhrase: ThrowingPhrase });
    expect(applyMedicalPhrases({ phrases: [] }, 'bp')).toBe(false);
  });
});

describe('Browser recognition context & non-blocking processLocally fallback', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('forwards StartOptions.context to phrase biasing and probes processLocally non-blockingly with fallback retry', async () => {
    vi.useFakeTimers();
    const assignedPhrases: Array<Array<{ phrase: string; boost: number }>> = [];
    class FakePhrase {
      constructor(readonly phrase: string, readonly boost: number) {}
    }
    vi.stubGlobal('window', { SpeechRecognitionPhrase: FakePhrase });

    const instances: FakeLocalRecognition[] = [];
    const availableSpy = vi.fn(async () => 'available');

    class FakeLocalRecognition implements BrowserRecognitionLike {
      static available = availableSpy;
      lang = '';
      interimResults = false;
      continuous = true;
      maxAlternatives = 0;
      processLocally = false;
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
      starts = 0;
      aborts = 0;

      constructor() {
        Object.defineProperty(this, 'phrases', {
          configurable: true,
          get: () => [],
          set: (value: Array<{ phrase: string; boost: number }>) => {
            assignedPhrases.push(value);
          },
        });
        instances.push(this);
      }

      start(): void { this.starts += 1; }
      stop(): void {}
      abort(): void { this.aborts += 1; }
    }

    const snapshots: RecordingSnapshot[] = [];
    const recognizer = createBrowserRecognizer({
      Recognition: FakeLocalRecognition as unknown as new () => BrowserRecognitionLike,
    });

    // First start: strictly synchronous, applies context phrases, triggers probe in background.
    expect(recognizer.start({ recordingId: 'r1', isOnline: () => true, context: 'bp' }, (s) => snapshots.push(s))).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0]!.starts).toBe(1);
    expect(instances[0]!.processLocally).toBe(false);
    expect(availableSpy).toHaveBeenCalledTimes(1);
    expect(availableSpy).toHaveBeenCalledWith({ langs: ['hi-IN'], processLocally: true });
    expect(assignedPhrases[0]?.map((p) => p.phrase)).toEqual(
      MEDICAL_PHRASES_BY_CONTEXT.bp!.map((p) => p.phrase),
    );

    // Let background availability probe resolve.
    await Promise.resolve();
    await Promise.resolve();

    // End run 1 so run 2 starts with cached 'available' -> sets processLocally = true.
    instances[0]!.onaudiostart?.();
    instances[0]!.onend?.();
    vi.advanceTimersByTime(0);

    expect(instances).toHaveLength(2);
    expect(instances[1]!.processLocally).toBe(true);
    expect(instances[1]!.starts).toBe(1);
    expect(availableSpy).toHaveBeenCalledTimes(1);

    // If on-device recognition fails with language-not-supported, retry immediately with localDisabled = true.
    instances[1]!.onerror?.({ error: 'language-not-supported' });
    vi.advanceTimersByTime(0);

    expect(instances).toHaveLength(3);
    expect(instances[1]!.aborts).toBe(1);
    expect(instances[2]!.processLocally).toBe(false);
    expect(instances[2]!.starts).toBe(1);
    expect(snapshots.some((s) => s.status === 'error')).toBe(false);

    recognizer.cancel();
  });

  it('retries without processLocally on service-not-allowed and fails normally if cloud also errors', async () => {
    vi.useFakeTimers();
    const instances: FakeRec[] = [];
    class FakeRec implements BrowserRecognitionLike {
      static available = vi.fn(async () => 'available');
      lang = '';
      interimResults = false;
      continuous = true;
      maxAlternatives = 0;
      processLocally = false;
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
      constructor() { instances.push(this); }
      start(): void {}
      stop(): void {}
      abort(): void {}
    }

    const snapshots: RecordingSnapshot[] = [];
    const recognizer = createBrowserRecognizer({
      Recognition: FakeRec as unknown as new () => BrowserRecognitionLike,
    });
    recognizer.start({ recordingId: 'r-probe', isOnline: () => true }, (s) => snapshots.push(s));
    await Promise.resolve();
    await Promise.resolve();
    recognizer.cancel();

    expect(recognizer.start({ recordingId: 'r-local', isOnline: () => true }, (s) => snapshots.push(s))).toBe(true);
    expect(instances.at(-1)!.processLocally).toBe(true);

    instances.at(-1)!.onerror?.({ error: 'service-not-allowed' });
    vi.advanceTimersByTime(0);
    expect(instances.at(-1)!.processLocally).toBe(false);
    expect(snapshots.at(-1)!.status).toBe('connecting');

    instances.at(-1)!.onerror?.({ error: 'service-not-allowed' });
    expect(snapshots.at(-1)).toMatchObject({
      status: 'error',
      error: { code: 'service-not-allowed', recoverable: false },
    });
  });
});
