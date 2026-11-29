// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { signOut } from '../../src/app/profile';
import { selectClaimReadiness, selectMonthlyClaims } from '../../src/domain/claims';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { selectDailyBriefing } from '../../src/domain/dailyBriefing';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { calendarDayDiff, followUpTaskId, selectFollowUpTasks } from '../../src/domain/followUpPlanner';
import { parseVisit } from '../../src/domain/parser/parseVisit';
import { selectPatientMemory } from '../../src/domain/patientMemory';
import { processTranscript } from '../../src/domain/process';
import type { Visit } from '../../src/domain/types';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import { p1Copy } from '../../src/i18n/p1';
import { p2Copy } from '../../src/i18n/p2';
import { voiceCopy } from '../../src/i18n/voice';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import { createSyncRunner } from '../../src/services/sync';

type MockResultEvent = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
};

class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];

  lang = 'hi-IN';
  interimResults = true;
  continuous = false;
  maxAlternatives = 3;
  phrases: unknown[] = [];
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onsoundstart: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onspeechend: (() => void) | null = null;
  onsoundend: (() => void) | null = null;
  onaudioend: (() => void) | null = null;
  onnomatch: (() => void) | null = null;
  onresult: ((event: MockResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;

  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }

  start(): void {
    this.started = true;
    this.onstart?.();
  }

  stop(): void {
    this.stopped = true;
    this.onend?.();
  }

  abort(): void {
    this.aborted = true;
    this.onend?.();
  }

  emitFinal(transcript: string): void {
    this.onaudiostart?.();
    this.onspeechstart?.();
    this.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript }], { isFinal: true, length: 1 })],
    });
    this.onspeechend?.();
  }

  emitInterim(transcript: string): void {
    this.onaudiostart?.();
    this.onspeechstart?.();
    this.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript }], { isFinal: false, length: 1 })],
    });
  }
}

class MockSpeechRecognitionPhrase {
  constructor(readonly phrase: string, readonly boost: number) {}
}

function setupSpeechGlobals() {
  MockSpeechRecognition.instances = [];
  vi.stubGlobal('SpeechRecognition', MockSpeechRecognition);
  vi.stubGlobal('SpeechRecognitionPhrase', MockSpeechRecognitionPhrase);
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [{ id: 'hi:hi-IN', name: 'Hindi', language: 'hi-IN' }],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  return { synthesis };
}

function getButton(name: string | RegExp, root: ParentNode = document): HTMLButtonElement {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button')];
  const matches = buttons.filter((btn) => {
    const aria = btn.getAttribute('aria-label') ?? '';
    const text = btn.textContent?.trim() ?? '';
    return typeof name === 'string'
      ? aria === name || text === name
      : name.test(aria) || name.test(text);
  });
  if (matches.length !== 1) {
    throw new Error(
      `Expected 1 button matching ${String(name)}, found ${matches.length}: ${buttons
        .map((b) => `[aria="${b.getAttribute('aria-label') ?? ''}" text="${b.textContent?.trim() ?? ''}"]`)
        .join(', ')}`,
    );
  }
  return matches[0]!;
}

function getHeading(name: string | RegExp, root: ParentNode = document): HTMLElement {
  const headings = [...root.querySelectorAll<HTMLElement>('h1, h2, h3')];
  const matches = headings.filter((h) => {
    const text = h.textContent?.trim() ?? '';
    return typeof name === 'string' ? text === name : name.test(text);
  });
  if (matches.length !== 1) {
    throw new Error(
      `Expected 1 heading matching ${String(name)}, found ${matches.length}: ${headings
        .map((h) => h.textContent?.trim() ?? '')
        .join(', ')}`,
    );
  }
  return matches[0]!;
}

function latestRecognition(): MockSpeechRecognition {
  const rec = MockSpeechRecognition.instances.at(-1);
  if (!rec) throw new Error('No SpeechRecognition instance was created');
  return rec;
}

async function speakIntoAssistant(text: string) {
  await act(async () => {
    fireEvent.click(getButton(p0Copy.assistant.startMic));
  });
  const rec = latestRecognition();
  await act(async () => {
    rec.emitFinal(text);
    fireEvent.click(getButton(p0Copy.assistant.stopMic));
  });
}

async function speakIntoMicControl(buttonName: string | RegExp, text: string) {
  await act(async () => {
    fireEvent.click(getButton(buttonName));
  });
  const rec = latestRecognition();
  await act(async () => {
    rec.emitFinal(text);
  });
  await act(async () => {
    fireEvent.click(getButton(voiceCopy.stop));
  });
}

async function seedSavedVisit({
  visitId,
  beneficiaryId,
  clockMs,
  transcript,
  followUpOverride,
  followUpSource,
  sync = true,
  verify = false,
}: {
  visitId: string;
  beneficiaryId: string;
  clockMs: number;
  transcript: string;
  followUpOverride?: string;
  followUpSource?: { visitId: string; revision: number; dueDate: string };
  sync?: boolean;
  verify?: boolean;
}): Promise<Visit> {
  let now = clockMs;
  const clock = () => new Date(now);
  const repo = createLocalVisitRepository({ clock });
  const beneficiary = repo.getSnapshot()!.beneficiaries.find((b) => b.id === beneficiaryId)!;
  const draft = createWorkingDraft(beneficiary, { clock, createId: () => visitId });
  let engine = processTranscript(initializeEngine(draft, `sess-${visitId}`), transcript, 'typed').state;
  if (followUpOverride) {
    engine = {
      ...engine,
      visit: {
        ...engine.visit,
        followUpDate: {
          ...engine.visit.followUpDate,
          value: followUpOverride,
          state: 'needs_confirmation',
          version: engine.visit.followUpDate.version + 1,
          source: 'typed',
          evidence: [`Follow-up ${followUpOverride}`],
        },
      },
    };
  }
  now += 5_000;
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, clock).state;
    now += 1_000;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, clock);
  const final = validateForFinalization(engine);
  if (!final.ok) throw new Error(`Seed failed: ${final.reasons.map((r) => r.code).join(',')}`);
  const workingVisit: Visit = {
    ...final.candidate.visit,
    status: 'working',
    savedAt: null,
    ruleVersion: '',
    flags: [],
    syncStatus: 'not_queued',
    verificationStatus: 'not_submitted',
    syncedAt: null,
    verifiedAt: null,
    verifiedRevision: null,
  };
  const draftRes = repo.saveDraft({
    visit: workingVisit,
    transcriptInput: transcript,
    submittedTranscript: transcript,
    inputMode: 'typed',
    step: 'review',
    updatedAt: clock().toISOString(),
    ...(followUpSource
      ? {
        followUpTask: {
          taskId: followUpTaskId(followUpSource.visitId),
          sourceVisitId: followUpSource.visitId,
          sourceRevision: followUpSource.revision,
          dueDate: followUpSource.dueDate,
        },
      }
      : {}),
  });
  if (!draftRes.ok) throw new Error(`saveDraft failed: ${draftRes.code}`);
  now += 5_000;
  const acceptRes = await repo.accept(final.candidate);
  if (!acceptRes.ok) throw new Error(`accept failed: ${acceptRes.code}`);
  if (sync) {
    now += 5_000;
    const runner = createSyncRunner({ repository: repo, clock, isOnline: () => true });
    await runner.run();
    if (verify) {
      now += 5_000;
      const synced = repo.getSnapshot()!.remoteVisits.find((v) => v.id === visitId)!;
      const verifyRes = repo.verifyVisit({
        visitId: synced.id,
        revision: synced.revision,
        expectedGeneration: repo.getGeneration(),
        expectedFingerprint: getVerificationFingerprint(synced),
      });
      if (!verifyRes.ok) throw new Error(`verify failed: ${verifyRes.code}`);
    }
  }
  return repo.getSnapshot()!.savedVisits.find((v) => v.id === visitId)!;
}

async function teachVocabularyEntry(
  alias: string,
  category: 'symptom' | 'medicine' | 'beneficiary' | 'hint',
  targetValue: string,
) {
  fireEvent.click(getButton(p2Copy.vocabulary.teachButton));
  fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), { target: { value: alias } });
  fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), { target: { value: category } });
  fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.targetLabel), { target: { value: targetValue } });
  fireEvent.click(getButton(p2Copy.vocabulary.reviewStepButton));
  fireEvent.click(getButton(p2Copy.vocabulary.saveButton));
}

function tickAllFinalCheckboxesAndSave() {
  for (const checkbox of document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    if (!checkbox.checked) fireEvent.click(checkbox);
  }
  fireEvent.click(getButton('पुष्टि करके सेव करें'));
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  localStorage.removeItem(STORAGE_KEY);
  signOut();
  setLang('hi');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Agent E — Cross-Feature End-to-End Journeys (P0, P1, P2 & App)', () => {
  it('Journey A — Complete Field Day: briefing -> voice nav -> PatientMemory -> missing resolution -> offline save -> follow-up -> sync -> ANM correction via voice -> verify -> claim count 1 & zero money -> updated briefing', async () => {
    let nowMs = Date.parse('2026-10-25T04:30:00.000Z');
    const stepClock = () => new Date(nowMs);
    const v0 = await seedSavedVisit({
      visitId: 'visit-oct-p01',
      beneficiaryId: 'P01',
      clockMs: nowMs,
      transcript: 'Chhah mahine, BP 118 by 78, pairon mein halki soojan, IFA de diya, ek mahine baad follow-up.',
      followUpOverride: '2026-11-27',
      sync: true,
      verify: true,
    });

    // Advance to field day: 2026-11-27 10:00 IST
    nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const repository = createLocalVisitRepository({ clock: stepClock });
    const { synthesis } = setupSpeechGlobals();
    render(<App clock={stepClock} repository={repository} synthesis={synthesis} />);

    // 1. Morning Daily Briefing + audio
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('7');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('0');
    expect(screen.getByTestId('follow-up-reminder')).toHaveTextContent('1 आज देय फॉलो-अप');
    fireEvent.click(getButton(p0Copy.briefing.listen));
    expect(synthesis.speak).toHaveBeenCalledTimes(1);

    // 2. Check P01 PatientMemory via VoiceAssistant, then voice nav to next beneficiary (P04)
    fireEvent.click(getButton(p0Copy.assistant.title));
    fireEvent.click(getButton(p0Copy.assistant.allowConsent));
    await speakIntoAssistant('रमेश वाली सुनीता की पिछली मुलाकात बताओ');
    expect(document.querySelector('[role="dialog"] [role="status"]')).toHaveTextContent('118/78');

    await speakIntoAssistant('अगली मरीज़');
    expect(document.querySelector('[role="dialog"] [role="status"]')).toHaveTextContent('मीना देवी');
    fireEvent.click(getButton('चुनें', document.querySelector('[role="dialog"]')!));

    // Consent was already granted via VoiceAssistant; P04 opens directly in Capture with PatientMemoryCard
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P04');
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-phase', 'ready');
    expect(screen.getByTestId('patient-memory')).toHaveTextContent(p0Copy.memory.firstVisit);

    // 3. Record new visit for P04 via voice with missing followUpDate
    await speakIntoMicControl(voiceCopy.labels.start, 'सात महीने, BP 130 by 90, सिर दर्द है, IFA दे दिया');
    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());

    // 4. Confirm extracted values & resolve missing followUpDate via voice -> confirm
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    for (let i = 0; i < 2; i += 1) {
      await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
      await speakIntoMicControl(voiceCopy.labels.confirmation, 'हाँ');
    }
    await waitFor(() => expect(getHeading('अगली मुलाक़ात कब है?')).toBeVisible());
    await speakIntoMicControl(voiceCopy.labels.correction, 'एक हफ्ते बाद');
    await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
    await speakIntoMicControl(voiceCopy.labels.confirmation, 'हाँ');
    await waitFor(() => expect(getHeading('लक्षण और दवा की जाँच')).toBeVisible());
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));

    // 5. Switch offline before saving, then save offline
    fireEvent.click(getButton(/वापस/));
    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(document.querySelector('button[role="switch"]')!);
    fireEvent.click(getButton('वापस'));
    fireEvent.click(getButton(/अधूरी मुलाक़ात जारी रखें/));
    await waitFor(() => expect(getHeading('अंतिम जाँच')).toBeVisible());
    nowMs += 30_000;
    await act(async () => {
      tickAllFinalCheckboxesAndSave();
    });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());
    const p04Visit = repository.getSnapshot()!.savedVisits.find((v) => v.beneficiaryId === 'P04')!;
    expect(p04Visit.syncStatus).toBe('queued');
    expect(repository.getSnapshot()!.outbox).toHaveLength(1);
    fireEvent.click(getButton('आज की सूची पर जाएँ'));

    // 6. Complete linked follow-up task (for P01 from October v0) -> verifies PatientMemoryCard with 118/78
    const followUpCard = document.querySelector(`[data-follow-up-task-id="${followUpTaskId(v0.id)}"]`) as HTMLElement;
    expect(followUpCard).not.toBeNull();
    fireEvent.click(getButton(p0Copy.followUp.startFollowUp, followUpCard));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
    fireEvent.click(screen.getByText('पिछली मुलाक़ातें देखें'));
    const captureMemory = screen.getByTestId('patient-memory');
    expect(within(captureMemory).getByText(/118 \/ 78/)).toBeVisible();
    expect(within(captureMemory).getByText(/6 महीने/)).toBeVisible();

    const p01Textarea = screen.getByLabelText('मुलाक़ात का विवरण लिखें');
    fireEvent.change(p01Textarea, {
      target: { value: 'Saat mahine, BP 126 by 84, koi lakshan nahi, IFA de diya, ek hafte baad follow-up.' },
    });
    await act(async () => {
      fireEvent.submit(p01Textarea.closest('form')!);
    });
    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    for (let i = 0; i < 3; i += 1) {
      await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
      fireEvent.click(getButton('हाँ, सही है'));
    }
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));
    // Longitudinal BP delta on FinalReview (+8 / +6 vs 118/78)
    expect(within(screen.getByTestId('patient-memory')).getByText(/\+8 \/ \+6/)).toBeVisible();
    nowMs += 30_000;
    await act(async () => {
      tickAllFinalCheckboxesAndSave();
    });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());
    fireEvent.click(getButton('आज की सूची पर जाएँ'));
    expect(repository.getSnapshot()!.followUpCompletions).toHaveLength(1);

    // 7. Reconnect & sync both offline visits
    fireEvent.click(getButton('सेटिंग्स'));
    nowMs += 10_000;
    fireEvent.click(document.querySelector('button[role="switch"]')!);
    await waitFor(() => {
      expect(repository.getSnapshot()!.outbox).toHaveLength(0);
      expect(repository.getSnapshot()!.remoteVisits).toHaveLength(3);
    });

    // 8. ANM dashboard -> request correction on P04's visit (r1)
    fireEvent.click(getButton('ANM डेमो खोलें'));
    const p04Card = screen.getByText('मीना देवी').closest('article')!;
    fireEvent.click(getButton('समीक्षा खोलें', p04Card));
    fireEvent.click(getButton(p1Copy.anm.requestCorrectionToggle));
    fireEvent.click(screen.getByRole('checkbox', { name: /ब्लड प्रेशर/ }));
    fireEvent.change(screen.getByLabelText(p1Copy.anm.reasonLabel), { target: { value: 'BP फिर से जाँचें' } });
    nowMs += 10_000;
    fireEvent.click(getButton(p1Copy.anm.submitRequest));
    expect(getButton('सत्यापित करें')).toBeDisabled();
    fireEvent.click(getButton('ASHA मोड पर लौटें'));

    // 9. Resolve correction via voice (VoiceAssistant -> MicControl -> voice confirmation)
    fireEvent.click(getButton(p0Copy.assistant.title));
    await speakIntoAssistant('सुधार खोलो');
    fireEvent.click(getButton(p0Copy.assistant.startCorrection, document.querySelector('[role="dialog"]')!));
    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());

    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    await waitFor(() => expect(getButton('नहीं, बदलें')).toBeVisible());
    await act(async () => {
      fireEvent.click(getButton('नहीं, बदलें'));
    });
    await speakIntoMicControl(voiceCopy.labels.correction, 'BP 124 by 82');
    await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
    await speakIntoMicControl(voiceCopy.labels.confirmation, 'हाँ');
    await waitFor(() => expect(getHeading('लक्षण और दवा की जाँच')).toBeVisible());
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));

    nowMs += 10_000;
    await act(async () => {
      tickAllFinalCheckboxesAndSave();
    });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());
    fireEvent.click(getButton('आज की सूची पर जाएँ'));

    // 10. Wait for r2 sync -> ANM verifies r2
    await waitFor(() => {
      const snap = repository.getSnapshot()!;
      expect(snap.outbox).toHaveLength(0);
      expect(snap.remoteVisits.find((v) => v.id === p04Visit.id)?.revision).toBe(2);
      expect(snap.correctionRequests?.[0]?.status).toBe('resolved_after_sync');
    });

    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(getButton('ANM डेमो खोलें'));
    const p04RevCard = screen.getByText('मीना देवी').closest('article')!;
    fireEvent.click(getButton('समीक्षा खोलें', p04RevCard));
    nowMs += 10_000;
    fireEvent.click(getButton('सत्यापित करें'));
    expect(screen.getByText(p1Copy.anm.verifiedImmutableNotice)).toBeVisible();
    fireEvent.click(getButton('ASHA मोड पर लौटें'));

    // 11. Check Claim status: exact count 1 for P04 (ANC-4), no duplicate from r1->r2, zero invented money
    fireEvent.click(getButton(/^दावा/));
    const anc4Stage = screen.getByTestId('claim-stage-4');
    expect(anc4Stage).toHaveTextContent('दर्ज1');
    expect(anc4Stage).toHaveTextContent('दावा-योग्य1');
    expect(screen.getByTestId('claim-total-amount')).toHaveTextContent('—');
    const readiness = selectClaimReadiness(
      repository.getSnapshot()!.savedVisits,
      '2026-11',
      repository.getSnapshot()!.correctionRequests,
    );
    expect(readiness.totals.amount).toBeNull();
    expect(readiness.items.filter((item) => item.visitId === p04Visit.id)).toHaveLength(1);
    expect(readiness.items.find((item) => item.visitId === p04Visit.id)?.reason).toBe('documentation_ready');

    // 12. Updated Daily Briefing
    fireEvent.click(getButton(/^आज/));
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('2');
    expect(screen.getByTestId('briefing-today-queued')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-today-pending-anm')).toHaveTextContent('1');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('1');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('6');
  });

  it('Journey B — Ambiguous Patient and Vocabulary: shared nickname P01/P05 never auto-picks, clarifies P01 history, records with custom symptom, leaves P05 untouched', async () => {
    let nowMs = Date.parse('2026-11-10T04:30:00.000Z');
    const stepClock = () => new Date(nowMs);
    const priorP01 = await seedSavedVisit({
      visitId: 'prior-p01-b',
      beneficiaryId: 'P01',
      clockMs: nowMs,
      transcript: 'Chhah mahine, BP 120 by 80, IFA de diya, do hafte baad follow-up.',
      sync: true,
      verify: true,
    });

    nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const repository = createLocalVisitRepository({ clock: stepClock });
    const { synthesis } = setupSpeechGlobals();
    render(<App clock={stepClock} repository={repository} synthesis={synthesis} />);

    // Teach shared nickname 'मासी' -> P01 and P05, plus custom symptom 'तपन' -> fever
    fireEvent.click(getButton('सेटिंग्स'));
    await teachVocabularyEntry('मासी', 'beneficiary', 'P01');
    fireEvent.click(getButton(p2Copy.vocabulary.teachButton));
    fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.aliasLabel), { target: { value: 'मासी' } });
    fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.categoryLabel), { target: { value: 'beneficiary' } });
    fireEvent.change(screen.getByLabelText(p2Copy.vocabulary.targetLabel), { target: { value: 'P05' } });
    expect(screen.getByTestId('vocabulary-shared-collision-warning')).toBeVisible();
    fireEvent.click(getButton(p2Copy.vocabulary.reviewStepButton));
    fireEvent.click(getButton(p2Copy.vocabulary.saveButton));

    await teachVocabularyEntry('तपन', 'symptom', 'fever');
    fireEvent.click(getButton('वापस'));

    // Voice navigation with shared nickname 'मासी' must ask clarification, never auto-pick
    fireEvent.click(getButton(p0Copy.assistant.title));
    fireEvent.click(getButton(p0Copy.assistant.allowConsent));
    await speakIntoAssistant('मासी की पिछली मुलाकात बताओ');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(within(dialog as HTMLElement).getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    expect(getButton(/रमेश · घर 12/, dialog)).toBeVisible();
    expect(getButton(/महेश · घर 27/, dialog)).toBeVisible();
    expect(screen.queryByTestId('working-draft')).not.toBeInTheDocument();

    // Clarify to P01 by voice -> open P01 patient history detail
    await speakIntoAssistant('घर 12');
    expect(document.querySelector('[role="dialog"] [role="status"]')).toHaveTextContent('120/80');
    fireEvent.click(getButton(p0Copy.claims.openRecord, document.querySelector('[role="dialog"]')!));
    expect(getHeading('मुलाक़ात का विवरण')).toBeVisible();
    expect(screen.getByText(priorP01.id)).toBeVisible();

    // Select P01 via ambiguous nickname -> clarify -> open Capture
    fireEvent.click(getButton(p0Copy.assistant.title));
    await speakIntoAssistant('मासी को चुनो');
    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    fireEvent.click(getButton(/रमेश · घर 12/, document.querySelector('[role="dialog"]')!));
    fireEvent.click(getButton('चुनें', document.querySelector('[role="dialog"]')!));

    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-phase', 'ready');

    // Record visit using custom symptom vocabulary 'तपन' via voice; verify hints exclude nickname
    await speakIntoMicControl(
      voiceCopy.labels.start,
      'सात महीने, BP 128 by 84, तपन है, IFA दे दिया, एक हफ्ते बाद follow-up',
    );
    const visitRec = latestRecognition();
    const phraseStrings = visitRec.phrases.map((item) => (item as { phrase: string }).phrase);
    expect(phraseStrings).toContain('तपन');
    expect(phraseStrings).not.toContain('मासी');

    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());
    expect(screen.getByText('बुखार')).toBeVisible();
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    for (let i = 0; i < 3; i += 1) {
      await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
      fireEvent.click(getButton('हाँ, सही है'));
    }
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));
    nowMs += 30_000;
    await act(async () => {
      tickAllFinalCheckboxesAndSave();
    });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());

    const snap = repository.getSnapshot()!;
    const p01Visits = snap.savedVisits.filter((v) => v.beneficiaryId === 'P01');
    const p05Visits = snap.savedVisits.filter((v) => v.beneficiaryId === 'P05');
    expect(p01Visits).toHaveLength(2);
    expect(p01Visits[1]?.symptoms.value).toEqual(['fever']);
    expect(p01Visits[1]?.symptoms.evidence).toContain('तपन है');
    expect(p05Visits).toHaveLength(0);
    expect(selectPatientMemory('P05', snap.savedVisits, '2026-11-27').visitCount).toBe(0);
  });

  it('Journey C — Interrupted Correction: voice interruption offline -> reload full <App /> -> correction draft recovered & requested/edited fields require fresh confirmation -> manual completion -> sync -> verify r2 -> no duplicate claims or follow-up tasks', async () => {
    let nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const v1 = await seedSavedVisit({
      visitId: 'visit-c-r1',
      beneficiaryId: 'P01',
      clockMs: nowMs,
      transcript: 'Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.',
      sync: true,
      verify: false,
    });
    nowMs = Date.parse(v1.syncedAt!) + 10_000;
    const stepClock = () => new Date(nowMs);

    const repo1 = createLocalVisitRepository({ clock: stepClock });
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { synthesis } = setupSpeechGlobals();
    const ui1 = render(<App clock={stepClock} repository={repo1} synthesis={synthesis} />);

    // 1. ANM requests BP correction on r1
    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(getButton('ANM डेमो खोलें'));
    fireEvent.click(getButton('समीक्षा खोलें'));
    fireEvent.click(getButton(p1Copy.anm.requestCorrectionToggle));
    fireEvent.click(screen.getByRole('checkbox', { name: /ब्लड प्रेशर/ }));
    fireEvent.change(screen.getByLabelText(p1Copy.anm.reasonLabel), { target: { value: 'BP दोबारा जांचें' } });
    nowMs += 10_000;
    fireEvent.click(getButton(p1Copy.anm.submitRequest));
    fireEvent.click(getButton('ASHA मोड पर लौटें'));

    // 2. Open correction request & start voice correction -> interrupt offline mid-speech
    fireEvent.click(getButton(p0Copy.correction.startCorrection));
    fireEvent.click(getButton('अनुमति दें'));
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    await act(async () => {
      fireEvent.click(getButton('नहीं, बदलें'));
    });

    await act(async () => {
      fireEvent.click(getButton(voiceCopy.labels.correction));
    });
    const rec = latestRecognition();
    await act(async () => {
      rec.emitInterim('BP 125');
      onlineSpy.mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      rec.onspeechend?.();
    });

    // Offline error shown and interim text offered only as recovery (never auto-submitted)
    expect(screen.getByText('BP 125')).toBeVisible();
    expect(repo1.getSnapshot()!.workingDraft?.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });

    // Also verify recovery button populates typed correction & edited field confirmed before reload STILL reverts to needs_confirmation on reload
    fireEvent.click(getButton(voiceCopy.recoveredUse));
    expect(screen.getByLabelText('सही जानकारी लिखें')).toHaveValue('BP 125');
    fireEvent.change(screen.getByLabelText('सही जानकारी लिखें'), { target: { value: '125 by 85' } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText('सही जानकारी लिखें').closest('form')!);
    });
    await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
    fireEvent.click(getButton('हाँ, सही है'));
    expect(repo1.getSnapshot()!.workingDraft?.visit.bp.state).toBe('confirmed');
    expect(repo1.getSnapshot()!.workingDraft?.visit.bp.value).toEqual({ systolic: 125, diastolic: 85 });

    // 3. Reload full <App /> while offline
    ui1.unmount();
    const repo2 = createLocalVisitRepository({ clock: stepClock });
    const { synthesis: synthesis2 } = setupSpeechGlobals();
    render(<App clock={stepClock} repository={repo2} synthesis={synthesis2} />);

    expect(getButton(/अधूरी मुलाक़ात जारी रखें/)).toBeVisible();
    expect(getButton(p0Copy.correction.resumeCorrection)).toBeVisible();
    fireEvent.click(getButton(p0Copy.correction.resumeCorrection));

    // Consent re-asked on reload; declining allows manual completion
    expect(screen.getByText('रिकॉर्डिंग आपकी अनुमति से होगी।')).toBeVisible();
    fireEvent.click(getButton('लिखकर भरें'));

    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());
    // Requested & edited field bp MUST require fresh confirmation, while untouched fields stay confirmed
    const fieldCardByHeading = (title: string) =>
      [...document.querySelectorAll('.capture-extracted .capture-field-card')].find(
        (el) => el.querySelector('h2')?.textContent?.trim() === title,
      ) as HTMLElement;
    const bpCard = fieldCardByHeading('ब्लड प्रेशर');
    expect(within(bpCard).getByText('पुष्टि बाकी है')).toBeVisible();
    expect(within(bpCard).getByText('125 / 85')).toBeVisible();
    const monthsCard = fieldCardByHeading('गर्भावस्था');
    expect(within(monthsCard).getByText('पुष्टि हो गई')).toBeVisible();

    // 4. Complete manually via NumericKeypad -> 124 / 82 -> save offline
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    await waitFor(() => expect(getButton('नहीं, बदलें')).toBeVisible());
    await act(async () => {
      fireEvent.click(getButton('नहीं, बदलें'));
    });
    if (!screen.queryByLabelText('ऊपर वाला BP')) {
      fireEvent.click(getButton('अंकों से भरें'));
    }
    fireEvent.change(screen.getByLabelText('ऊपर वाला BP'), { target: { value: '124' } });
    fireEvent.change(screen.getByLabelText('नीचे वाला BP'), { target: { value: '82' } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText('ऊपर वाला BP').closest('form')!);
    });
    await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
    fireEvent.click(getButton('हाँ, सही है'));
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));

    nowMs += 20_000;
    await act(async () => {
      tickAllFinalCheckboxesAndSave();
    });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());
    expect(repo2.getSnapshot()!.savedVisits.find((v) => v.id === v1.id)?.revision).toBe(2);
    expect(repo2.getSnapshot()!.savedVisits.find((v) => v.id === v1.id)?.syncStatus).toBe('queued');
    fireEvent.click(getButton('आज की सूची पर जाएँ'));

    // 5. Reconnect -> sync -> ANM verify r2 -> confirm no duplicated claims or follow-up tasks
    await act(async () => {
      onlineSpy.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => {
      expect(repo2.getSnapshot()!.outbox).toHaveLength(0);
      expect(repo2.getSnapshot()!.remoteVisits.find((v) => v.id === v1.id)?.revision).toBe(2);
    });

    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(getButton('ANM डेमो खोलें'));
    fireEvent.click(getButton('समीक्षा खोलें'));
    nowMs += 10_000;
    fireEvent.click(getButton('सत्यापित करें'));
    expect(screen.getByText(p1Copy.anm.verifiedImmutableNotice)).toBeVisible();
    fireEvent.click(getButton('ASHA मोड पर लौटें'));

    const snap = repo2.getSnapshot()!;
    const claims = selectClaimReadiness(snap.savedVisits, '2026-11', snap.correctionRequests);
    expect(claims.totals).toMatchObject({ recorded: 1, verified: 1, claimReady: 1, amount: null });
    expect(claims.items).toHaveLength(1);
    const tasks = selectFollowUpTasks(snap.savedVisits, snap.correctionRequests, snap.followUpCompletions, '2026-11-27');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ sourceVisitId: v1.id, sourceRevision: 2, dueDate: '2026-12-04' });
  });

  it('Journey D — Historical Change across distinct dates: longitudinal BP deltas and followUpDate correction agree across Memory, Planner, DailyBriefing, Correction history, and Claims', async () => {
    const v0 = await seedSavedVisit({
      visitId: 'hist-v0',
      beneficiaryId: 'P01',
      clockMs: Date.parse('2026-11-01T04:30:00.000Z'),
      transcript: 'Chhah mahine, BP 114 by 76, IFA de diya, ek hafte baad follow-up.',
      followUpOverride: '2026-11-10',
      sync: true,
      verify: true,
    });
    const v1 = await seedSavedVisit({
      visitId: 'hist-v1',
      beneficiaryId: 'P01',
      clockMs: Date.parse('2026-11-10T04:30:00.000Z'),
      transcript: 'Saat mahine, BP 122 by 82, IFA de diya, ek hafte baad follow-up.',
      followUpOverride: '2026-11-20',
      followUpSource: { visitId: v0.id, revision: 1, dueDate: '2026-11-10' },
      sync: true,
      verify: false,
    });
    const v2 = await seedSavedVisit({
      visitId: 'hist-v2',
      beneficiaryId: 'P01',
      clockMs: Date.parse('2026-11-27T04:30:00.000Z'),
      transcript: 'Saat mahine, BP 134 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.',
      followUpOverride: '2026-12-04',
      sync: true,
      verify: false,
    });

    let nowMs = Date.parse('2026-11-27T06:00:00.000Z');
    const stepClock = () => new Date(nowMs);
    const repository = createLocalVisitRepository({ clock: stepClock });

    const { synthesis } = setupSpeechGlobals();
    render(<App clock={stepClock} repository={repository} synthesis={synthesis} />);

    // Verify longitudinal BP delta and trend on VisitHistory for v2
    fireEvent.click(getButton(/^मुलाक़ातें/));
    const v2Card = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'विवरण देखें',
    )!;
    fireEvent.click(v2Card);
    fireEvent.click(screen.getByText('पिछली मुलाक़ातें देखें'));
    const v2Memory = screen.getByTestId('patient-memory');
    expect(within(v2Memory).getByText(/\+12 \/ \+8/)).toBeVisible();
    expect(within(v2Memory).getByText(/114\/76/)).toBeVisible();
    expect(within(v2Memory).getByText(/122\/82/)).toBeVisible();

    // Return to Today: verify v1 is overdue (7 days)
    fireEvent.click(getButton('मुलाक़ातों की सूची पर जाएँ'));
    fireEvent.click(getButton(/^आज/));
    const overdueCard = document.querySelector(`[data-follow-up-task-id="${followUpTaskId(v1.id)}"]`) as HTMLElement;
    expect(overdueCard).toHaveTextContent('7 दिन देर');

    // Request correction on v1 changing followUpDate to 2026-11-30
    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(getButton('ANM डेमो खोलें'));
    const v1AnmCard = screen.getAllByText('10 नव॰ 2026')[0]!.closest('article')!;
    fireEvent.click(getButton('समीक्षा खोलें', v1AnmCard));
    fireEvent.click(getButton(p1Copy.anm.requestCorrectionToggle));
    fireEvent.click(screen.getByRole('checkbox', { name: /अगली मुलाक़ात/ }));
    fireEvent.change(screen.getByLabelText(p1Copy.anm.reasonLabel), { target: { value: 'तारीख़ सुधारें' } });
    nowMs += 10_000;
    fireEvent.click(getButton(p1Copy.anm.submitRequest));
    fireEvent.click(getButton('ASHA मोड पर लौटें'));

    // Claims during open correction on v1
    let snap = repository.getSnapshot()!;
    expect(
      selectClaimReadiness(snap.savedVisits, '2026-11', snap.correctionRequests).items.find((i) => i.visitId === v1.id)?.reason,
    ).toBe('correction_requested');

    // Complete v1 correction -> 2026-11-30
    fireEvent.click(getButton(p0Copy.correction.startCorrection));
    fireEvent.click(getButton('लिखकर भरें'));
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    await waitFor(() => expect(getButton('नहीं, बदलें')).toBeVisible());
    await act(async () => {
      fireEvent.click(getButton('नहीं, बदलें'));
    });
    fireEvent.change(screen.getByLabelText('सही जानकारी लिखें'), { target: { value: '2026-11-30' } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText('सही जानकारी लिखें').closest('form')!);
    });
    await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
    fireEvent.click(getButton('हाँ, सही है'));
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));
    nowMs += 10_000;
    await act(async () => {
      tickAllFinalCheckboxesAndSave();
    });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());
    fireEvent.click(getButton('आज की सूची पर जाएँ'));

    await waitFor(() => {
      expect(repository.getSnapshot()!.outbox).toHaveLength(0);
      expect(repository.getSnapshot()!.remoteVisits.find((v) => v.id === v1.id)?.revision).toBe(2);
    });

    // Cross-surface agreement across all 5 views
    snap = repository.getSnapshot()!;
    // 1. Patient Memory timeline
    const mem = selectPatientMemory('P01', snap.savedVisits, '2026-11-27');
    expect(mem.visits.map((v) => [v.visitId, v.revision, v.followUpDate])).toEqual([
      [v0.id, 1, '2026-11-10'],
      [v1.id, 2, '2026-11-30'],
      [v2.id, 1, '2026-12-04'],
    ]);
    // 2. Follow-up Planner
    const updatedV1Task = document.querySelector(`[data-follow-up-task-id="${followUpTaskId(v1.id)}"]`) as HTMLElement;
    expect(updatedV1Task).toHaveTextContent('30 नव॰ 2026');
    expect(updatedV1Task).toHaveTextContent(p0Copy.followUp.statusLabels.upcoming);
    // 3. Daily Briefing
    const briefing = selectDailyBriefing(snap, '2026-11-27');
    if (!briefing.available) throw new Error('Expected available briefing');
    expect(briefing.deliveredCorrectionCount).toBe(0);
    expect(briefing.followUpSummary.overdueCount).toBe(0);
    expect(briefing.followUpSummary.upcomingCount).toBe(2); // v1(30 Nov), v2(4 Dec); v0 was completed by v1
    // 4. Correction history timeline in VisitHistory
    fireEvent.click(getButton(/^मुलाक़ातें/));
    const v1HistoryCard = screen.getAllByText(/\br2\b/)[0]!.closest('article')!;
    fireEvent.click(getButton('विवरण देखें', v1HistoryCard));
    const revSummary = screen.getByText(p1Copy.history.priorRevisionsSummary(1));
    expect(revSummary).toBeVisible();
    fireEvent.click(revSummary);
    expect(screen.getByText(/20 नव॰ 2026 → 30 नव॰ 2026/)).toBeVisible();
    // 5. Claim readiness explanation
    const claims = selectClaimReadiness(snap.savedVisits, '2026-11', snap.correctionRequests);
    expect(claims.totals.recorded).toBe(3);
    expect(claims.items.find((i) => i.visitId === v1.id)?.reason).toBe('awaiting_anm');
  });

  it('Journey E — Boundaries & Resets: IST midnight, month-end, leap year, disabled/deleted vocabulary, duplicate/verified correction rejections, and full reset cleanup', async () => {
    // 1. IST 23:55 -> 00:05 midnight transition (2026-11-27 23:55 IST = 18:25Z -> 2026-11-28 00:05 IST = 18:35Z)
    let nowMs = Date.parse('2026-11-27T18:25:00.000Z');
    const clock = () => new Date(nowMs);
    const repo = createLocalVisitRepository({ clock });
    const p01 = repo.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
    const controller = createVisitController({ clock, persistence: repo });
    controller.start(p01);
    controller.consent('declined', controller.getSnapshot().context!);
    await controller.submitTranscript('Saat mahine, BP 120 by 80, ek hafte baad follow-up', 'typed', controller.getSnapshot().context!);
    controller.continue(controller.getSnapshot().context!);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(controller.getSnapshot().context!);
    nowMs = Date.parse('2026-11-27T18:35:00.000Z'); // 00:05 IST on 2026-11-28!
    controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    await controller.finalize(controller.getSnapshot().context!);
    const midnightVisit = repo.getSnapshot()!.savedVisits[0]!;
    expect(midnightVisit.visitDate).toBe('2026-11-27');
    expect(midnightVisit.savedAt).toBe('2026-11-27T18:35:00.000Z');
    const briefingNov28 = selectDailyBriefing(repo.getSnapshot()!, '2026-11-28');
    if (!briefingNov28.available) throw new Error('Expected briefing');
    expect(briefingNov28.savedTodayCount).toBe(0);
    expect(briefingNov28.monthlyRecordedCount).toBe(1);

    // 2. Month-end Nov 30 23:55 IST -> Dec 1 00:05 IST (same UTC day 2026-11-30!)
    localStorage.clear();
    const nov30 = await seedSavedVisit({
      visitId: 'nov-30-visit',
      beneficiaryId: 'P02',
      clockMs: Date.parse('2026-11-30T18:25:00.000Z'), // 23:55 IST Nov 30
      transcript: 'Paanch mahine, BP 118 by 78, ek hafte baad follow-up',
      sync: false,
    });
    const dec01 = await seedSavedVisit({
      visitId: 'dec-01-visit',
      beneficiaryId: 'P03',
      clockMs: Date.parse('2026-11-30T18:35:00.000Z'), // 00:05 IST Dec 1
      transcript: 'Chhah mahine, BP 122 by 80, ek hafte baad follow-up',
      sync: false,
    });
    expect(nov30.visitDate).toBe('2026-11-30');
    expect(dec01.visitDate).toBe('2026-12-01');
    const monthRepo = createLocalVisitRepository({ clock: () => new Date('2026-11-30T18:35:00.000Z') });
    expect(selectMonthlyClaims(monthRepo.getSnapshot()!.savedVisits, '2026-11').totals.recorded).toBe(1);
    expect(selectMonthlyClaims(monthRepo.getSnapshot()!.savedVisits, '2026-12').totals.recorded).toBe(1);

    // 3. Leap year boundaries (2024-02-28 -> 2024-02-29 vs 2025-02-28 -> 2025-03-01)
    const b2024 = createBeneficiaries(() => new Date('2024-01-31T04:30:00.000Z'))[0]!;
    const dJan24 = createWorkingDraft(b2024, { clock: () => new Date('2024-01-31T04:30:00.000Z'), createId: () => 'leap-jan-24' });
    expect(parseVisit('ek mahine baad follow-up', { draft: dJan24, source: 'typed' }).fields.followUpDate.value).toBe('2024-02-29');

    const dJan25 = createWorkingDraft(
      createBeneficiaries(() => new Date('2025-01-31T04:30:00.000Z'))[0]!,
      { clock: () => new Date('2025-01-31T04:30:00.000Z'), createId: () => 'leap-jan-25' },
    );
    expect(parseVisit('ek mahine baad follow-up', { draft: dJan25, source: 'typed' }).fields.followUpDate.value).toBe('2025-02-28');

    const dFeb24 = createWorkingDraft(
      createBeneficiaries(() => new Date('2024-02-28T04:30:00.000Z'))[0]!,
      { clock: () => new Date('2024-02-28T04:30:00.000Z'), createId: () => 'leap-feb-24' },
    );
    expect(parseVisit('tomorrow follow-up', { draft: dFeb24, source: 'typed' }).fields.followUpDate.value).toBe('2024-02-29');
    expect(parseVisit('2024-02-29 follow-up', { draft: dFeb24, source: 'typed' }).fields.followUpDate.state).toBe('needs_confirmation');

    const dFeb25 = createWorkingDraft(
      createBeneficiaries(() => new Date('2025-02-28T04:30:00.000Z'))[0]!,
      { clock: () => new Date('2025-02-28T04:30:00.000Z'), createId: () => 'leap-feb-25' },
    );
    expect(parseVisit('1 din baad follow-up', { draft: dFeb25, source: 'typed' }).fields.followUpDate.value).toBe('2025-03-01');
    expect(parseVisit('2025-02-29 follow-up', { draft: dFeb25, source: 'typed' }).fields.followUpDate.state).toBe('invalid');
    expect(calendarDayDiff('2024-02-28', '2024-03-01')).toBe(2);
    expect(calendarDayDiff('2025-02-28', '2025-03-01')).toBe(1);

    // 4. Verified visit correction rejection (isolated prior to live <App /> mount so localStorage generation stays isolated)
    localStorage.clear();
    let eNow = Date.parse('2026-11-27T04:30:00.000Z');
    const p02Visit = await seedSavedVisit({
      visitId: 'e-p02-verified',
      beneficiaryId: 'P02',
      clockMs: eNow,
      transcript: 'Paanch mahine, BP 118 by 76, ek hafte baad follow-up',
      sync: true,
      verify: true,
    });
    const vRepo = createLocalVisitRepository({ clock: () => new Date(eNow) });
    const vP02 = vRepo.getSnapshot()!.remoteVisits.find((v) => v.id === p02Visit.id)!;
    expect(
      vRepo.requestCorrection({
        visitId: vP02.id,
        expectedRevision: vP02.revision,
        expectedFingerprint: getVerificationFingerprint(vP02),
        expectedGeneration: vRepo.getGeneration(),
        requestId: 'req-after-verify',
        fields: ['bp'],
        reason: 'Too late',
      }),
    ).toEqual({ ok: false, code: 'VISIT_ALREADY_VERIFIED' });

    // 5. Disabling/deleting vocabulary after saving records, duplicate correction rejections, and full reset cleanup
    localStorage.clear();
    const eClock = () => new Date(eNow);
    const eRepo = createLocalVisitRepository({ clock: eClock });
    const { synthesis } = setupSpeechGlobals();
    render(<App clock={eClock} repository={eRepo} synthesis={synthesis} />);

    // Teach vocabulary & save Visit 1 with custom symptom 'तपन' -> fever
    fireEvent.click(getButton('सेटिंग्स'));
    await teachVocabularyEntry('तपन', 'symptom', 'fever');
    await teachVocabularyEntry('मासी', 'beneficiary', 'P01');
    fireEvent.click(getButton('वापस'));

    fireEvent.click(document.querySelector('button[data-beneficiary-id="P01"]')!);
    fireEvent.click(getButton('अनुमति दें'));
    const input = screen.getByLabelText('मुलाक़ात का विवरण लिखें');
    fireEvent.change(input, { target: { value: 'Saat mahine, BP 120 by 80, तपन hai, IFA de diya, ek hafte baad follow-up.' } });
    await act(async () => { fireEvent.submit(input.closest('form')!); });
    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());
    fireEvent.click(getButton('जानकारी की पुष्टि करें'));
    for (let i = 0; i < 3; i += 1) {
      await waitFor(() => expect(getButton('हाँ, सही है')).toBeEnabled());
      fireEvent.click(getButton('हाँ, सही है'));
    }
    fireEvent.click(getButton('आगे बढ़ें — अंतिम जाँच'));
    eNow += 10_000;
    await act(async () => { tickAllFinalCheckboxesAndSave(); });
    await waitFor(() => expect(getHeading('मुलाक़ात सेव हो गई।')).toBeVisible());
    const savedV1 = eRepo.getSnapshot()!.savedVisits[0]!;
    expect(savedV1.symptoms.value).toEqual(['fever']);
    fireEvent.click(getButton('आज की सूची पर जाएँ'));

    await waitFor(() => expect(eRepo.getSnapshot()!.remoteVisits).toHaveLength(1));

    // Disable 'तपन' & delete 'मासी'; saved Visit 1 stays intact
    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(getButton('बंद करें — तपन'));
    fireEvent.click(getButton('हटाएँ — मासी'));
    fireEvent.click(getButton('वापस'));
    expect(eRepo.getSnapshot()!.savedVisits[0]!.symptoms.value).toEqual(['fever']);

    // Duplicate correction attempt on open request
    const remoteV1 = eRepo.getSnapshot()!.remoteVisits[0]!;
    eNow += 10_000;
    const req1 = eRepo.requestCorrection({
      visitId: remoteV1.id,
      expectedRevision: remoteV1.revision,
      expectedFingerprint: getVerificationFingerprint(remoteV1),
      expectedGeneration: eRepo.getGeneration(),
      requestId: 'req-dup-1',
      fields: ['bp'],
      reason: 'Check BP',
    });
    expect(req1.ok).toBe(true);
    const dupReq = eRepo.requestCorrection({
      visitId: remoteV1.id,
      expectedRevision: remoteV1.revision,
      expectedFingerprint: getVerificationFingerprint(remoteV1),
      expectedGeneration: eRepo.getGeneration(),
      requestId: 'req-dup-2',
      fields: ['monthsPregnant'],
      reason: 'Another request',
    });
    expect(dupReq).toEqual({ ok: false, code: 'CORRECTION_ALREADY_OPEN' });
    expect(
      eRepo.verifyVisit({
        visitId: remoteV1.id,
        revision: remoteV1.revision,
        expectedGeneration: eRepo.getGeneration(),
        expectedFingerprint: getVerificationFingerprint(remoteV1),
      }),
    ).toEqual({ ok: false, code: 'CORRECTION_OPEN' });

    // 6. Full reset cleanup during pending state:
    // Verify disabled 'तपन' stops matching + keep pending working draft + offline toggle + open correction before reset
    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(document.querySelector('button[role="switch"]')!);
    fireEvent.click(getButton('वापस'));
    fireEvent.click(document.querySelector('button[data-beneficiary-id="P03"]')!);
    const p03Input = screen.getByLabelText('मुलाक़ात का विवरण लिखें');
    fireEvent.change(p03Input, { target: { value: 'Chhah mahine, BP 120 by 80, तपन hai' } });
    await act(async () => { fireEvent.submit(p03Input.closest('form')!); });
    await waitFor(() => expect(getHeading('निकाली गई जानकारी')).toBeVisible());
    const symCard = [...document.querySelectorAll('.capture-extracted .capture-field-card')].find(
      (el) => el.querySelector('h2')?.textContent?.trim() === 'लक्षण',
    ) as HTMLElement;
    expect(symCard).toHaveAttribute('data-field-state', 'missing');
    expect(eRepo.getSnapshot()!.workingDraft?.visit.symptoms.value).toBeNull();
    fireEvent.click(getButton('वापस'));

    // Trigger full reset from Settings while working draft, open correction, vocabulary, and offline setting exist
    fireEvent.click(getButton('सेटिंग्स'));
    fireEvent.click(getButton('डेमो रीसेट करें'));
    const resetDialog = screen.getByRole('alertdialog');
    fireEvent.click(getButton('डेमो रीसेट करें', resetDialog));

    const afterReset = eRepo.getSnapshot()!;
    expect(afterReset.workingDraft).toBeNull();
    expect(afterReset.savedVisits).toEqual([]);
    expect(afterReset.outbox).toEqual([]);
    expect(afterReset.remoteVisits).toEqual([]);
    expect(afterReset.correctionRequests).toEqual([]);
    expect(afterReset.followUpCompletions).toEqual([]);
    expect(afterReset.revisionHistory).toEqual([]);
    expect(afterReset.revisionLinks).toEqual([]);
    expect(afterReset.vocabulary?.scopes).toEqual({});
    expect(afterReset.settings.simulatedOffline).toBe(false);
    expect(afterReset.consent).toBe('unknown');
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('8');
  });

  // ---------------------------------------------------------------------------
  // Isolated strict defect repros (DO NOT weaken assertions — real bugs found)
  // ---------------------------------------------------------------------------
  describe('Isolated Cross-Feature Defect Repros', () => {
    it('Defect E-1 [S1]: same-day visit correction overwrites savedAt and inverts selectPatientMemory timeline + VisitHistory prior context', async () => {
      const v1 = await seedSavedVisit({
        visitId: 'same-day-v1',
        beneficiaryId: 'P01',
        clockMs: Date.parse('2026-11-27T04:00:00.000Z'), // 09:30 IST
        transcript: 'Saat mahine, BP 120 by 80, ek hafte baad follow-up.',
        sync: true,
        verify: false,
      });
      const v2 = await seedSavedVisit({
        visitId: 'same-day-v2',
        beneficiaryId: 'P01',
        clockMs: Date.parse('2026-11-27T05:30:00.000Z'), // 11:00 IST
        transcript: 'Saat mahine, BP 132 by 86, ek hafte baad follow-up.',
        sync: true,
        verify: false,
      });

      let nowMs = Date.parse('2026-11-27T07:00:00.000Z'); // 12:30 IST
      const clock = () => new Date(nowMs);
      const repo = createLocalVisitRepository({ clock });
      const remoteV1 = repo.getSnapshot()!.remoteVisits.find((v) => v.id === v1.id)!;
      repo.requestCorrection({
        visitId: remoteV1.id,
        expectedRevision: remoteV1.revision,
        expectedFingerprint: getVerificationFingerprint(remoteV1),
        expectedGeneration: repo.getGeneration(),
        requestId: 'req-same-day',
        fields: ['bp'],
        reason: 'Update morning BP',
      });
      const controller = createVisitController({ clock, persistence: repo });
      controller.startCorrection(
        repo.getSnapshot()!.savedVisits.find((v) => v.id === v1.id)!,
        repo.getSnapshot()!.correctionRequests![0]!,
        'declined',
      );
      controller.editField('bp', controller.getSnapshot().context!);
      const origin = controller.getSnapshot().engine!.activeParseRequest!.origin;
      if (!('field' in origin)) throw new Error('Expected targeted origin');
      await controller.submitCorrection('122 by 82', 'typed', origin);
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
      controller.continue(controller.getSnapshot().context!);
      controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
      nowMs += 5_000;
      await controller.finalize(controller.getSnapshot().context!);

      const visits = repo.getSnapshot()!.savedVisits;
      const memAll = selectPatientMemory('P01', visits, '2026-11-27');
      // Chronologically v1 (created 09:30 IST) MUST precede v2 (created 11:00 IST)
      expect(memAll.visits.map((v) => v.visitId)).toEqual([v1.id, v2.id]);
      const memBeforeV2 = selectPatientMemory('P01', visits, v2.visitDate, {
        excludeVisitId: v2.id,
        beforeSavedAt: v2.savedAt,
      });
      expect(memBeforeV2.latest?.visitId).toBe(v1.id);
    });

    it('Defect E-2 [S2]: granting consent via VoiceAssistant/Settings after a prior declined visit leaves VisitController & MicControl blocked with no-consent', async () => {
      const clock = () => new Date('2026-11-27T04:30:00.000Z');
      const repo = createLocalVisitRepository({ clock });
      repo.updatePreferences({ consent: 'declined' });
      const { synthesis } = setupSpeechGlobals();
      render(<App clock={clock} repository={repo} synthesis={synthesis} />);

      fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
      fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.allowConsent }));
      fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.cancel }));

      fireEvent.click(document.querySelector('button[data-beneficiary-id="P01"]')!);
      expect(screen.getByRole('button', { name: 'बोलना शुरू करें' })).toBeEnabled();
    });

    it('Defect E-3 [S2]: mounted <App /> claimMonth remains stuck on 2026-11 across IST month-end rollover (Nov 30 23:55 -> Dec 1 00:05 IST)', async () => {
      let nowMs = Date.parse('2026-11-30T18:25:00.000Z'); // 2026-11-30 23:55 IST
      const clock = () => new Date(nowMs);
      const repo = createLocalVisitRepository({ clock });
      const { synthesis } = setupSpeechGlobals();
      render(<App clock={clock} repository={repo} synthesis={synthesis} />);

      // Cross IST midnight into Dec 1 00:05 IST while app stays mounted
      nowMs = Date.parse('2026-11-30T18:35:00.000Z'); // 2026-12-01 00:05 IST
      fireEvent.click(document.querySelector('button[data-beneficiary-id="P01"]')!);
      fireEvent.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
      const input = screen.getByLabelText('मुलाक़ात का विवरण लिखें');
      fireEvent.change(input, { target: { value: 'Saat mahine, BP 120 by 80, ek hafte baad follow-up.' } });
      await act(async () => { fireEvent.submit(input.closest('form')!); });
      await waitFor(() => expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible());
      fireEvent.click(screen.getByRole('button', { name: 'जानकारी की पुष्टि करें' }));
      for (let i = 0; i < 3; i += 1) {
        await waitFor(() => expect(screen.getByRole('button', { name: 'हाँ, सही है' })).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'हाँ, सही है' }));
      }
      fireEvent.click(screen.getByRole('button', { name: 'आगे बढ़ें — अंतिम जाँच' }));
      await act(async () => { tickAllFinalCheckboxesAndSave(); });
      await waitFor(() => expect(screen.getByRole('heading', { name: 'मुलाक़ात सेव हो गई।' })).toBeVisible());
      fireEvent.click(screen.getByRole('button', { name: 'आज की सूची पर जाएँ' }));

      // Navigate to Claim tab: should default to 2026-12 and reflect the Dec 1 visit
      fireEvent.click(screen.getByRole('button', { name: /^दावा/ }));
      expect(screen.getByLabelText('महीना चुनें')).toHaveValue('2026-12');
      expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('1');
    });

    it('Defect E-4 [S2]: OptionalReview swallows INVALID_CORRECTION and leaves ClarificationCard & Continue locked when targeted optional edit introduces contradiction', async () => {
      const clock = () => new Date('2026-11-27T04:30:00.000Z');
      const repo = createLocalVisitRepository({ clock });
      const { synthesis } = setupSpeechGlobals();
      render(<App clock={clock} repository={repo} synthesis={synthesis} />);

      fireEvent.click(document.querySelector('button[data-beneficiary-id="P01"]')!);
      fireEvent.click(screen.getByRole('button', { name: 'लिखकर भरें' }));
      const input = screen.getByLabelText('मुलाक़ात का विवरण लिखें');
      fireEvent.change(input, { target: { value: 'Saat mahine, BP 120 by 80, pairon mein soojan hai, ek hafte baad follow-up.' } });
      await act(async () => { fireEvent.submit(input.closest('form')!); });
      await waitFor(() => expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible());
      fireEvent.click(screen.getByRole('button', { name: 'जानकारी की पुष्टि करें' }));
      for (let i = 0; i < 3; i += 1) {
        await waitFor(() => expect(screen.getByRole('button', { name: 'हाँ, सही है' })).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'हाँ, सही है' }));
      }
      await waitFor(() => expect(screen.getByRole('heading', { name: 'लक्षण और दवा की जाँच' })).toBeVisible());

      const symptomsCard = screen.getByText('लक्षण').closest<HTMLElement>('.field-card')!;
      fireEvent.click(within(symptomsCard).getByRole('button', { name: 'लक्षण बदलें' }));
      const optInput = screen.getByLabelText('सही जानकारी लिखें');
      fireEvent.change(optInput, { target: { value: 'सूजन नहीं है' } });
      await act(async () => { fireEvent.submit(optInput.closest('form')!); });

      // Must surface the INVALID_CORRECTION alert instead of silently leaving controls disabled
      expect(screen.getByRole('alert')).toBeVisible();
    });

    it('Defect E-5 [S3]: DueList BeneficiaryCard suppresses queued sync badge when beneficiary has an older verified visit and a newer queued visit', async () => {
      await seedSavedVisit({
        visitId: 'p01-old-verified',
        beneficiaryId: 'P01',
        clockMs: Date.parse('2026-11-10T04:30:00.000Z'),
        transcript: 'Chhah mahine, BP 118 by 78, ek hafte baad follow-up.',
        sync: true,
        verify: true,
      });
      await seedSavedVisit({
        visitId: 'p01-new-queued',
        beneficiaryId: 'P01',
        clockMs: Date.parse('2026-11-27T04:30:00.000Z'),
        transcript: 'Saat mahine, BP 126 by 84, ek hafte baad follow-up.',
        sync: false,
        verify: false,
      });

      const clock = () => new Date('2026-11-27T04:30:00.000Z');
      const repo = createLocalVisitRepository({ clock });
      const { synthesis } = setupSpeechGlobals();
      render(<App clock={clock} repository={repo} synthesis={synthesis} />);

      const p01Card = document.querySelector('button[data-beneficiary-id="P01"]')!;
      expect(p01Card).toHaveTextContent('डेमो सिंक बाकी है');
    });
  });
});
