// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { createElement, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewFlag } from '../../src/components/ReviewFlag';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER, type ParseContext } from '../../src/domain/engineContracts';
import { MAX_PARSER_TRANSCRIPT_CHARS, parseVisit } from '../../src/domain/parser/parseVisit';
import { evaluateFinalReview } from '../../src/domain/rules';
import type { Field, Visit } from '../../src/domain/types';
import { AnmDashboard } from '../../src/features/anm/AnmDashboard';
import { VoiceAssistant } from '../../src/features/assistant/VoiceAssistant';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';

const BASE_CONTEXT: ParseContext = {
  draft: { id: 'draft-fix', beneficiaryId: 'P01', visitType: 'ANC', ancStage: 3, revision: 1, visitDate: '2026-11-29' },
  source: 'browser',
};

const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard',
  recognitionSupported: true,
  synthesisSupported: true,
  hindiVoiceAvailable: true,
};

function assertDisjointValidSpans(transcript: string, spans: readonly { start: number; end: number; text: string; field: string }[]) {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 0; i < sorted.length; i += 1) {
    const s = sorted[i]!;
    expect(transcript.slice(s.start, s.end)).toBe(s.text);
    if (i > 0) {
      expect(s.start).toBeGreaterThanOrEqual(sorted[i - 1]!.end);
    }
  }
}

function confirmedField<T>(value: T, evidence: string): Field<T> {
  const confirmedAt = fixedClock().toISOString();
  return { value, state: 'confirmed', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: 1, confirmedAt };
}

function makeFlaggedSyncedVisit(): Visit {
  const beneficiary = createBeneficiaries(fixedClock)[0]!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => 'v-flagged' });
  let engine = initializeEngine({
    ...draft,
    bp: confirmedField({ systolic: 150, diastolic: 100 }, 'BP 150/100'),
    monthsPregnant: confirmedField(7, 'Saat mahine'),
    followUpDate: confirmedField(addCalendarDays(draft.visitDate, 7)!, 'Ek hafte baad'),
    symptoms: {
      ...confirmedField(['headache'], 'सिर दर्द है'),
      findings: [{ concept: 'headache', status: 'present', context: 'reported', evidence: ['सिर दर्द है'] }],
    },
    medicinesGiven: {
      ...confirmedField(['IFA'], 'IFA de diya'),
      findings: [{ concept: 'IFA', status: 'present', context: 'reported', evidence: ['IFA de diya'] }],
    },
  }, 'sess-flagged');
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const res = validateForFinalization(engine);
  if (!res.ok) throw new Error('Invalid fixture');
  const review = evaluateFinalReview(res.candidate);
  return {
    ...res.candidate.visit,
    flags: [...review.flags],
    ruleVersion: review.ruleVersion,
    status: 'saved',
    savedAt: '2026-11-27T04:31:00.000Z',
    syncStatus: 'synced',
    syncedAt: '2026-11-27T04:32:00.000Z',
    verificationStatus: 'pending',
    verifiedAt: null,
    verifiedRevision: null,
  };
}

afterEach(() => {
  cleanup();
  setLang('hi');
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('Hackathon readiness fixes (DR-063, DR-064, DR-065, bounded input)', () => {
  it('DR-063: prevents backward negation spill across unpunctuated live Whisper clauses', () => {
    const c01Live = 'मरीज सात महीने की गर्भवती है बीपी एक सौ बीस बता असी है कोई लक्षण नहीं है आई एफ ए की गोली दे दी दो हफ्ते बाद अगली जांच है';
    const r1 = parseVisit(c01Live, BASE_CONTEXT);
    expect(r1.fields.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(r1.fields.monthsPregnant.value).toBe(7);
    expect(r1.fields.followUpDate.value).toBe('2026-12-13');
    expect(r1.fields.symptoms.value).toEqual([]);
    expect(r1.fields.medicinesGiven.state).toBe('needs_confirmation');
    expect(r1.fields.medicinesGiven.value).toEqual(['IFA']);
    assertDisjointValidSpans(c01Live, r1.evidenceSpans);

    // Also prevents spill after a negated specific symptom ("बुखार नहीं है आई एफ ए की गोली दे दी")
    const specificNeg = 'बुखार नहीं है आई एफ ए की गोली दे दी';
    const r2 = parseVisit(specificNeg, BASE_CONTEXT);
    expect(r2.fields.symptoms.value).toEqual([]);
    expect(r2.fields.medicinesGiven.value).toEqual(['IFA']);
    assertDisjointValidSpans(specificNeg, r2.evidenceSpans);
  });

  it('DR-063: produces zero overlapping evidence spans on unpunctuated live Whisper holdout outputs', () => {
    const ho01 = 'चार महीने की गर्भवती है बीपी116 बता चौहत्तर आया है हल्का सिर्फ दर्भ है आयरन की गोली दी गई दस दिन बाद फिर मिलना';
    const ho02 = 'सेवन मंथ्स प्रेग्नेंट बीपी128 बाय फॉर नौ सिम्टन्स टी टी इंजेक्शन गिवन फॉलो अप आफ्टर टू वीक्स';
    const ho11 = 'छह महीने बी पी एक सौ चौंतीस बता छियासी पैरों में हल्की सूजन आई एफ ए दी गई दो हफ्ते बाद फॉलो अप';

    const r1 = parseVisit(ho01, BASE_CONTEXT);
    expect(r1.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(r1.fields.followUpDate.value).toBe('2026-12-09');
    assertDisjointValidSpans(ho01, r1.evidenceSpans);

    const r2 = parseVisit(ho02, BASE_CONTEXT);
    expect(r2.fields.monthsPregnant.value).toBe(7);
    expect(r2.fields.medicinesGiven.value).toEqual(['TT']);
    expect(r2.fields.followUpDate.value).toBe('2026-12-13');
    assertDisjointValidSpans(ho02, r2.evidenceSpans);

    const r11 = parseVisit(ho11, BASE_CONTEXT);
    expect(r11.fields.bp.value).toEqual({ systolic: 134, diastolic: 86 });
    expect(r11.fields.symptoms.value).toEqual(['swelling']);
    expect(r11.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(r11.fields.followUpDate.value).toBe('2026-12-13');
    assertDisjointValidSpans(ho11, r11.evidenceSpans);
  });

  it('bounds pathological 50,000-character transcript parsing well under 150 ms with valid UTF-16 spans', () => {
    const header = 'सात महीने की गर्भवती है, बीपी 130/90, पैरों में सूजन, IFA दे दिया, एक हफ्ते बाद फॉलो अप। ';
    const pathological = header + 'बुखार नहीं है, सिर दर्द नहीं है, कोई दिक्कत नहीं। '.repeat(1_200);
    expect(pathological.length).toBeGreaterThan(50_000);
    expect(MAX_PARSER_TRANSCRIPT_CHARS).toBe(4_000);

    const t0 = performance.now();
    const res = parseVisit(pathological, BASE_CONTEXT);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(150);
    expect(res.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(res.fields.monthsPregnant.value).toBe(7);
    expect(res.fields.medicinesGiven.value).toEqual(['IFA']);
    for (const span of res.evidenceSpans) {
      expect(pathological.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it('DR-065: renders localized English review flag labels for BP_WITH_SYMPTOMS in ReviewFlag and AnmDashboard', () => {
    setLang('en');
    const flagged = makeFlaggedSyncedVisit();
    const bpSymFlag = flagged.flags.find((f) => f.code === 'BP_WITH_SYMPTOMS')!;
    expect(bpSymFlag).toBeDefined();

    render(createElement(ReviewFlag, { flag: bpSymFlag }));
    expect(screen.getByText('Elevated BP reported with headache or blurred vision')).toBeVisible();
    cleanup();

    const repo = createLocalVisitRepository({ clock: fixedClock });
    const snapshot = {
      ...repo.getSnapshot()!,
      savedVisits: [flagged],
      remoteVisits: [flagged],
    };
    render(createElement(AnmDashboard, { repository: repo, snapshot, onReturn: vi.fn() }));
    expect(screen.getByText('Elevated BP reported with headache or blurred vision')).toBeVisible();
    expect(screen.queryByText(bpSymFlag.reason)).not.toBeInTheDocument();
  });

  it('DR-064: restores keyboard focus to the VoiceAssistant trigger button after Escape closes the dialog', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const synthesis: SpeechSynthesisProvider = { getVoices: () => [], speak: vi.fn(async () => undefined), cancel: vi.fn() };
    const controller = createVisitController({ clock: fixedClock, cancelSpeech: () => { synthesis.cancel(); } });
    const voice = createVoiceCapture({
      recognizer: { start: vi.fn(() => true), stop: vi.fn(), cancel: vi.fn(), isActive: () => false },
      synthesis,
      controller,
      isOnline: () => true,
      capabilities: () => SUPPORTED,
      createId: () => 'rec-focus',
    });

    function Harness() {
      const [open, setOpen] = useState(false);
      return createElement(VoiceAssistant, {
        open,
        onOpen: () => setOpen(true),
        onClose: () => setOpen(false),
        voice,
        voiceConsent: 'granted',
        onGrantConsent: vi.fn(),
        beneficiaries,
        savedVisits: [],
        snapshot: null,
        today: '2026-11-27',
        activeClaimMonth: '2026-11',
        inVisit: false,
        canRequestReview: false,
        sessionGeneration: 0,
        currentRoute: 'today',
        onNavigate: vi.fn(),
        onSelectPatient: vi.fn(),
        onOpenVisitDetail: vi.fn(),
        onOpenReview: vi.fn(),
      });
    }

    render(createElement(Harness));
    const trigger = screen.getByRole('button', { name: p0Copy.assistant.title });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeVisible();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const reopenedTrigger = screen.getByRole('button', { name: p0Copy.assistant.title });
    expect(document.activeElement).toBe(reopenedTrigger);
  });
});
