// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAssistantCommand, resolveBeneficiaryQuery } from '../../src/domain/assistant';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import type { Field, Visit } from '../../src/domain/types';
import { VoiceAssistant } from '../../src/features/assistant/VoiceAssistant';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VoiceAvailability, VoiceCapture } from '../../src/features/voice/contracts';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { p0Copy } from '../../src/i18n/p0';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import type { SpeechCapabilities } from '../../src/services/speech/capabilities';
import type { RecordingSnapshot, RecordingStatus, SpeechSynthesisProvider } from '../../src/services/speech/contracts';

type AssistantProps = Parameters<typeof VoiceAssistant>[0];

const SUPPORTED: SpeechCapabilities = {
  recognition: 'standard',
  recognitionSupported: true,
  synthesisSupported: true,
  hindiVoiceAvailable: true,
};

function confirmedField<T>(value: T, evidence: string): Field<T> {
  const confirmedAt = fixedClock().toISOString();
  return { value, state: 'confirmed', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: 1, confirmedAt };
}

function makeSavedVisit(
  id: string,
  beneficiaryId: string,
  bp: { systolic: number; diastolic: number },
  status: 'queued' | 'synced' = 'synced',
  verified = false,
): Visit {
  const beneficiary = createBeneficiaries(fixedClock).find((b) => b.id === beneficiaryId)!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });
  let engine = initializeEngine({
    ...draft,
    bp: confirmedField(bp, `BP ${bp.systolic}/${bp.diastolic}`),
    monthsPregnant: confirmedField(7, 'Saat mahine'),
    followUpDate: confirmedField(addCalendarDays(draft.visitDate, 7)!, 'Ek hafte baad'),
    symptoms: confirmedField(['swelling'], 'Pairon mein soojan'),
    medicinesGiven: confirmedField(['IFA'], 'IFA de diya'),
  }, `sess-${id}`);
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const res = validateForFinalization(engine);
  if (!res.ok) throw new Error('Invalid fixture');
  return {
    ...res.candidate.visit,
    status: 'saved',
    savedAt: '2026-11-27T04:31:00.000Z',
    syncStatus: status,
    syncedAt: status === 'synced' ? '2026-11-27T04:32:00.000Z' : null,
    verificationStatus: verified ? 'verified' : status === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? '2026-11-27T04:33:00.000Z' : null,
    verifiedRevision: verified ? 1 : null,
  };
}

function makeSnapshot(savedVisits: Visit[]): PersistedSnapshot {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(fixedClock),
    workingDraft: null,
    savedVisits,
    outbox: savedVisits.filter((v) => v.syncStatus !== 'synced').map((v) => ({ visitId: v.id, revision: 1, attempts: 0, lastError: null })),
    remoteVisits: savedVisits.filter((v) => v.syncStatus === 'synced'),
    consent: 'granted',
    settings: { simulatedOffline: false },
  };
}

function makeVoiceHarness(opts: { online?: boolean; capabilities?: SpeechCapabilities } = {}) {
  let active = false;
  let deliver: ((snap: RecordingSnapshot) => void) | null = null;
  let lastDeliver: ((snap: RecordingSnapshot) => void) | null = null;
  const recognizer = {
    start: vi.fn((_o: unknown, onUpdate: (snap: RecordingSnapshot) => void) => {
      active = true;
      deliver = onUpdate;
      lastDeliver = onUpdate;
      return true;
    }),
    stop: vi.fn(() => {
      if (deliver) deliver({
        recordingId: 'rec-1', status: 'completed', finalText: '', interimText: '',
        soundDetected: false, elapsedMs: 100, runCount: 1, endReason: 'stopped', error: null,
      });
      active = false;
    }),
    cancel: vi.fn(() => { active = false; deliver = null; }),
    isActive: () => active,
  };
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  const controller = createVisitController({
    clock: fixedClock,
    cancelSpeech: () => { synthesis.cancel(); voice.cancel(); },
  });
  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => opts.online ?? true,
    capabilities: () => opts.capabilities ?? SUPPORTED,
    createId: () => 'rec-1',
  });
  const emit = (partial: Partial<RecordingSnapshot> & { status: RecordingStatus }) => {
    const target = deliver ?? lastDeliver;
    if (!target) throw new Error('No active recognizer callback');
    if (partial.status === 'completed' || partial.status === 'error' || partial.status === 'cancelled') active = false;
    target({
      recordingId: 'rec-1', finalText: '', interimText: '', soundDetected: true,
      elapsedMs: 250, runCount: 1, endReason: null, error: null, ...partial,
    });
  };
  return { recognizer, synthesis, controller, voice, emit };
}

function renderAssistant(overrides: Partial<AssistantProps> = {}) {
  const beneficiaries = createBeneficiaries(fixedClock);
  const visits = [
    makeSavedVisit('v-p01', 'P01', { systolic: 130, diastolic: 90 }, 'queued', false),
    makeSavedVisit('v-p05', 'P05', { systolic: 118, diastolic: 76 }, 'synced', true),
  ];
  const h = makeVoiceHarness();
  const callbacks = {
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onGrantConsent: vi.fn(),
    onNavigate: vi.fn(),
    onSelectPatient: vi.fn(),
    onOpenVisitDetail: vi.fn(),
    onOpenReview: vi.fn(),
  };
  const baseProps: AssistantProps = {
    open: true,
    voice: h.voice,
    voiceConsent: 'granted',
    beneficiaries,
    savedVisits: visits,
    snapshot: makeSnapshot(visits),
    today: '2026-11-27',
    activeClaimMonth: '2026-11',
    inVisit: false,
    canRequestReview: false,
    sessionGeneration: 0,
    currentRoute: 'today',
    ...callbacks,
    ...overrides,
  };
  const view = render(createElement(VoiceAssistant, baseProps));
  return { ...view, ...h, ...callbacks, baseProps, visits, beneficiaries };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('P0-02 Voice Navigation Assistant (VN-T01..VN-T08)', () => {
  it('VN-T01: resolves Hindi, Hinglish, and English navigation, briefing, patient memory, and claim intents', () => {
    expect(parseAssistantCommand('आज की मुलाकात दिखाओ')).toEqual({ kind: 'intent', intent: { kind: 'navigate', destination: 'today' } });
    expect(parseAssistantCommand('open visits')).toEqual({ kind: 'intent', intent: { kind: 'navigate', destination: 'visits' } });
    expect(parseAssistantCommand('क्लेम दिखाओ')).toEqual({ kind: 'intent', intent: { kind: 'navigate', destination: 'claim' } });
    expect(parseAssistantCommand('अगली मरीज़ कौन है')).toEqual({ kind: 'intent', intent: { kind: 'next_due' } });
    expect(parseAssistantCommand('how many visits remain')).toEqual({ kind: 'intent', intent: { kind: 'remaining_visits' } });
    expect(parseAssistantCommand('today summary')).toEqual({ kind: 'intent', intent: { kind: 'daily_briefing' } });
    expect(parseAssistantCommand('आज का साराश बताओ')).toEqual({ kind: 'intent', intent: { kind: 'daily_briefing' } });
    expect(parseAssistantCommand('कितने क्लेम तैयार हैं')).toEqual({ kind: 'intent', intent: { kind: 'claim_count' } });
    expect(parseAssistantCommand('मेरे क्लेम तैयार क्यों नहीं हैं?')).toEqual({ kind: 'intent', intent: { kind: 'claim_blockers' } });
    expect(parseAssistantCommand('समीक्षा खोलो')).toEqual({ kind: 'intent', intent: { kind: 'request_review' } });
    const rameshSunita = parseAssistantCommand('रमेश वाली सुनीता की मुलाकात शुरू करो');
    expect(rameshSunita.kind).toBe('intent');
    if (rameshSunita.kind === 'intent' && rameshSunita.intent.kind === 'select_patient') {
      expect(resolveBeneficiaryQuery(rameshSunita.intent.query, createBeneficiaries(fixedClock))).toMatchObject({
        status: 'unique',
        beneficiary: { id: 'P01', husbandName: 'रमेश' },
      });
    }

    const { onNavigate, onOpenVisitDetail, onClose } = renderAssistant();
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);

    fireEvent.change(input, { target: { value: 'आज का सारांश बताओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/आज आपने 2 मुलाक़ातें दर्ज की हैं/);

    fireEvent.change(input, { target: { value: 'मेरे क्लेम तैयार क्यों नहीं हैं?' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/1 रिकॉर्ड सिंक होने बाकी/);

    fireEvent.change(input, { target: { value: 'घर 27 वाली सुनीता की पिछली मुलाकात बताओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent('118/76');
    fireEvent.click(screen.getByRole('button', { name: p0Copy.claims.openRecord }));
    expect(onOpenVisitDetail).toHaveBeenCalledWith('v-p05');

    fireEvent.change(input, { target: { value: 'open claims' } });
    fireEvent.submit(input.closest('form')!);
    expect(onNavigate).toHaveBeenCalledWith('claim');
    expect(onClose).toHaveBeenCalled();
  });

  it('VN-T02: rejects negated, empty, unknown, conflicting, and unsafe commands with zero state mutation', () => {
    expect(parseAssistantCommand('')).toEqual({ kind: 'unknown', reason: 'empty' });
    expect(parseAssistantCommand('सेव मत करो')).toEqual({ kind: 'unknown', reason: 'negated' });
    expect(parseAssistantCommand('do not open claims')).toEqual({ kind: 'unknown', reason: 'negated' });
    expect(parseAssistantCommand("don't save")).toEqual({ kind: 'unknown', reason: 'negated' });
    expect(parseAssistantCommand('रीसेट करो')).toEqual({ kind: 'unknown', reason: 'unsafe' });
    expect(parseAssistantCommand('verify visit now')).toEqual({ kind: 'unknown', reason: 'unsafe' });
    expect(parseAssistantCommand('anm mode खोलो')).toEqual({ kind: 'unknown', reason: 'unsafe' });
    expect(parseAssistantCommand('submit claim now')).toEqual({ kind: 'unknown', reason: 'unsafe' });
    expect(parseAssistantCommand('आज का सारांश और क्लेम दिखाओ')).toEqual({ kind: 'unknown', reason: 'conflicting' });
    expect(parseAssistantCommand('मौसम कैसा है')).toEqual({ kind: 'unknown', reason: 'unsupported' });

    const { onNavigate, onSelectPatient, onOpenVisitDetail, onOpenReview, onClose } = renderAssistant();
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);

    for (const cmd of ['सेव मत करो', 'रीसेट करो', 'verify karo', 'आज का सारांश और क्लेम दिखाओ', 'अज्ञात वाक्य']) {
      fireEvent.change(input, { target: { value: cmd } });
      fireEvent.submit(input.closest('form')!);
      expect(screen.getByRole('alert')).toBeVisible();
      expect(screen.getByText(p0Copy.assistant.examplesHeading)).toBeVisible();
    }
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onSelectPatient).not.toHaveBeenCalled();
    expect(onOpenVisitDetail).not.toHaveBeenCalled();
    expect(onOpenReview).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('VN-T03: guards request_review to eligible visit phase and never calls finalize', () => {
    const blocked = renderAssistant({ inVisit: true, canRequestReview: false });
    const input1 = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(input1, { target: { value: 'आगे बढ़ो' } });
    fireEvent.submit(input1.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent(p0Copy.assistant.reviewUnavailable);
    expect(blocked.onOpenReview).not.toHaveBeenCalled();
    cleanup();

    const finalizeSpy = vi.fn();
    const allowed = renderAssistant({ inVisit: true, canRequestReview: true });
    allowed.controller.finalize = finalizeSpy;
    const input2 = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(input2, { target: { value: 'open review' } });
    fireEvent.submit(input2.closest('form')!);
    expect(allowed.onOpenReview).toHaveBeenCalledTimes(1);
    expect(allowed.onClose).toHaveBeenCalledTimes(1);
    expect(finalizeSpy).not.toHaveBeenCalled();
  });

  it('VN-T04: clarifies duplicate Sunita matches by tap or follow-up utterance without cross-patient leakage', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    expect(resolveBeneficiaryQuery('सुनीता', beneficiaries)).toMatchObject({
      status: 'ambiguous',
      matches: expect.arrayContaining([
        expect.objectContaining({ id: 'P01' }),
        expect.objectContaining({ id: 'P05' }),
      ]),
    });

    const { onSelectPatient } = renderAssistant();
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(input, { target: { value: 'सुनीता की पिछली मुलाकात बताओ' } });
    fireEvent.submit(input.closest('form')!);

    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    const rameshBtn = screen.getByRole('button', { name: /सुनीता देवी · रमेश · घर 12/ });
    const maheshBtn = screen.getByRole('button', { name: /सुनीता देवी · महेश · घर 27/ });
    expect(rameshBtn).toBeVisible();
    expect(maheshBtn).toBeVisible();

    // Follow-up refinement against matches resolves uniquely to P05 without leaking P01's 130/90 BP.
    fireEvent.change(input, { target: { value: 'घर 27' } });
    fireEvent.submit(input.closest('form')!);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('118/76');
    expect(status).not.toHaveTextContent('130/90');

    // Selecting Sunita via button tap resolves to P01 only after explicit confirmation button tap.
    fireEvent.change(input, { target: { value: 'सुनीता को चुनो' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: /सुनीता देवी · रमेश · घर 12/ }));
    expect(onSelectPatient).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'चुनें' }));
    expect(onSelectPatient).toHaveBeenCalledExactlyOnceWith('P01');
  });

  it('VN-T05: next_due and select_patient require explicit tap to open and never auto-discard an active draft', () => {
    const { onSelectPatient, onClose } = renderAssistant();
    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);

    fireEvent.change(input, { target: { value: 'अगली मरीज़' } });
    fireEvent.submit(input.closest('form')!);
    expect(onSelectPatient).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('मीना देवी');
    fireEvent.click(screen.getByRole('button', { name: 'चुनें' }));
    expect(onSelectPatient).toHaveBeenCalledWith('P04');
    expect(onClose).toHaveBeenCalled();
  });

  it('VN-T06: enforces mutual exclusion between clinical capture/confirmation, TTS, and assistant mic', () => {
    const h = makeVoiceHarness();
    const ben = createBeneficiaries(fixedClock)[0]!;
    h.controller.start(ben, 'granted');

    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.voice.isBusy?.()).toBe(true);
    const onFinal = vi.fn();
    expect(h.voice.startAssistant?.({ consentGranted: true, onFinal })).toBe(false);
    h.voice.cancel();

    expect(h.voice.startAssistant?.({ consentGranted: true, onFinal })).toBe(true);
    expect(h.voice.isBusy?.()).toBe(true);
    void h.voice.speak({ sessionId: 's1', language: 'hi-IN', text: 'नमस्ते' });
    expect(h.recognizer.cancel).toHaveBeenCalled();
    expect(h.voice.isBusy?.()).toBe(false);
    expect(onFinal).not.toHaveBeenCalled();

    expect(h.voice.startAssistant?.({ consentGranted: true, onFinal })).toBe(true);
    expect(h.voice.start({ kind: 'visit_summary' })).toBe(true);
    expect(h.controller.getSnapshot().phase).toBe('ready');
    h.voice.cancel();
  });

  it('VN-T07: stale guard cancels active mic/speech and drops late callbacks on close, route change, or generation change', () => {
    const view1 = renderAssistant({ currentRoute: 'today', sessionGeneration: 0 });
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    expect(view1.recognizer.start).toHaveBeenCalledTimes(1);

    view1.rerender(createElement(VoiceAssistant, { ...view1.baseProps, currentRoute: 'visits' }));
    expect(view1.recognizer.cancel).toHaveBeenCalled();
    act(() => { view1.emit({ status: 'completed', finalText: 'क्लेम दिखाओ', endReason: 'stopped' }); });
    expect(view1.onNavigate).not.toHaveBeenCalled();
    cleanup();

    const view2 = renderAssistant({ currentRoute: 'today', sessionGeneration: 1 });
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    view2.rerender(createElement(VoiceAssistant, { ...view2.baseProps, sessionGeneration: 2 }));
    act(() => { view2.emit({ status: 'completed', finalText: 'आज की मुलाकात दिखाओ', endReason: 'stopped' }); });
    expect(view2.onNavigate).not.toHaveBeenCalled();
    cleanup();

    const view3 = renderAssistant({ currentRoute: 'today', sessionGeneration: 0 });
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    view3.rerender(createElement(VoiceAssistant, { ...view3.baseProps, open: false }));
    expect(view3.recognizer.cancel).toHaveBeenCalled();
    act(() => { view3.emit({ status: 'completed', finalText: 'क्लेम दिखाओ', endReason: 'stopped' }); });
    expect(view3.onNavigate).not.toHaveBeenCalled();
    cleanup();

    const view4 = renderAssistant();
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.startMic }));
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.cancel }));
    expect(view4.onClose).toHaveBeenCalledTimes(1);
    act(() => { view4.emit({ status: 'completed', finalText: 'क्लेम दिखाओ', endReason: 'stopped' }); });
    expect(view4.onNavigate).not.toHaveBeenCalled();
  });

  it('VN-T08: keeps typed commands working when consent is unknown/declined or voice is unavailable', () => {
    const noConsent = renderAssistant({ voiceConsent: 'unknown' });
    expect(screen.getByText(p0Copy.assistant.consentNeeded)).toBeVisible();
    expect(screen.getByRole('button', { name: p0Copy.assistant.startMic })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.allowConsent }));
    expect(noConsent.onGrantConsent).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(input, { target: { value: 'आज का सारांश बताओ' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/आज आपने 2 मुलाक़ातें दर्ज की हैं/);
    cleanup();

    const offlineVoice = makeVoiceHarness({ online: false });
    const cachedOfflineState = { ...offlineVoice.voice.getState(), availability: 'offline' as VoiceAvailability };
    const mockVoice: VoiceCapture = {
      ...offlineVoice.voice,
      getState: () => cachedOfflineState,
    };
    renderAssistant({ voice: mockVoice, voiceConsent: 'granted' });
    expect(screen.getByText(p0Copy.assistant.voiceUnavailable)).toBeVisible();
    expect(screen.getByRole('button', { name: p0Copy.assistant.startMic })).toBeDisabled();

    const offlineInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(offlineInput, { target: { value: 'मेरे क्लेम तैयार क्यों नहीं हैं?' } });
    fireEvent.submit(offlineInput.closest('form')!);
    expect(screen.getByRole('status')).toHaveTextContent(/1 रिकॉर्ड सिंक होने बाकी/);
  });
});
