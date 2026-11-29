import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { processTranscript } from '../../src/domain/process';
import type { Visit } from '../../src/domain/types';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { fixedClock } from '../../src/fixtures/clock';
import { p0Copy } from '../../src/i18n/p0';
import type { LocalVisitRepository } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import type { RecordingSnapshot, SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import { createSyncRunner, type RemoteVisitAdapter } from '../../src/services/sync';

async function seedRepositoryWithPriorP01(): Promise<LocalVisitRepository> {
  const priorClock = () => new Date('2026-11-10T04:30:00.000Z');
  const seedRepo = createLocalVisitRepository({ clock: priorClock });
  const p01 = seedRepo.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
  const transcript = 'Chhah mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, do hafte baad follow-up.';
  const draft = createWorkingDraft(p01, { clock: priorClock, createId: () => 'prior-p01' });
  let engine = processTranscript(initializeEngine(draft, 'sess-prior-p01'), transcript, 'typed').state;
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, priorClock).state;
  }
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, priorClock);
  const final = validateForFinalization(engine);
  if (!final.ok) throw new Error('Invalid prior visit fixture');
  const workingVisit: Visit = {
    ...final.candidate.visit, status: 'working', savedAt: null, ruleVersion: '', flags: [],
    syncStatus: 'not_queued', verificationStatus: 'not_submitted', syncedAt: null, verifiedAt: null, verifiedRevision: null,
  };
  const draftRes = seedRepo.saveDraft({
    visit: workingVisit, transcriptInput: transcript, submittedTranscript: transcript,
    inputMode: 'typed', step: 'review', updatedAt: priorClock().toISOString(),
  });
  if (!draftRes.ok) throw new Error(`Seed draft failed: ${draftRes.code}`);
  const acceptRes = await seedRepo.accept(final.candidate);
  if (!acceptRes.ok) throw new Error(`Seed accept failed: ${acceptRes.code}`);
  const sync = createSyncRunner({ repository: seedRepo, clock: priorClock, isOnline: () => true });
  await sync.run();
  const synced = seedRepo.getSnapshot()!.remoteVisits[0]!;
  const verifyRes = seedRepo.verifyVisit({
    visitId: synced.id,
    revision: synced.revision,
    expectedGeneration: seedRepo.getGeneration(),
    expectedFingerprint: getVerificationFingerprint(synced),
  });
  if (!verifyRes.ok) throw new Error(`Seed verify failed: ${verifyRes.code}`);
  return createLocalVisitRepository({ clock: fixedClock });
}

function createVoiceHarness(repository: LocalVisitRepository) {
  let active = false;
  let onUpdate: ((snap: RecordingSnapshot) => void) | null = null;
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [{ id: 'hi:hi-IN', name: 'Hindi', language: 'hi-IN' }],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  const recognizer = {
    start: vi.fn((_opts: unknown, cb: (snap: RecordingSnapshot) => void) => {
      active = true;
      onUpdate = cb;
      cb({
        recordingId: 'rec-int', status: 'listening', finalText: '', interimText: '',
        soundDetected: true, elapsedMs: 10, runCount: 1, endReason: null, error: null,
      });
      return true;
    }),
    stop: vi.fn(),
    cancel: vi.fn(() => { active = false; onUpdate = null; }),
    isActive: () => active,
  };
  const holder: { voice: ReturnType<typeof createVoiceCapture> | null } = { voice: null };
  const controller = createVisitController({
    clock: fixedClock,
    persistence: repository,
    cancelSpeech: () => { synthesis.cancel(); holder.voice?.cancel(); },
  });
  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => true,
    capabilities: () => ({
      recognition: 'standard', recognitionSupported: true, synthesisSupported: true, hindiVoiceAvailable: true,
    }),
    createId: () => 'rec-int',
  });
  holder.voice = voice;
  const emitVoice = (partial: Partial<RecordingSnapshot>) => {
    if (!onUpdate) throw new Error('No active recognizer');
    if (partial.status === 'completed' || partial.status === 'error' || partial.status === 'cancelled') active = false;
    onUpdate({
      recordingId: 'rec-int', status: 'completed', finalText: '', interimText: '',
      soundDetected: true, elapsedMs: 200, runCount: 1, endReason: 'stopped', error: null, ...partial,
    });
  };
  return { repository, controller, voice, synthesis, recognizer, emitVoice };
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('P0 Integrated 7-Step Acceptance Journey', () => {
  it('completes briefing, assistant clarification, memory-backed capture, review, sync, ANM verification, and claims readiness end-to-end', async () => {
    const repository = await seedRepositoryWithPriorP01();
    const h = createVoiceHarness(repository);
    const remote: RemoteVisitAdapter = {
      upsert: vi.fn(async (visit) => ({ visitId: visit.id, revision: visit.revision, syncedAt: '2026-11-27T04:45:00.000Z' })),
    };

    render(<App clock={fixedClock} repository={repository} controller={h.controller} voice={h.voice} synthesis={h.synthesis} remote={remote} />);

    // Step 1: Daily Briefing on Today screen & cancellable audio.
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('0');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('7');
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('button', { name: p0Copy.briefing.listen }));
    expect(h.synthesis.speak).toHaveBeenCalledTimes(1);

    // Step 2: Voice Assistant asks for duplicate Sunita memory -> clarifies to P01 (Ramesh, house 12), opens history detail & returns.
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const assistantInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(assistantInput, { target: { value: 'सुनीता की पिछली मुलाकात बताओ' } });
    fireEvent.submit(assistantInput.closest('form')!);
    expect(screen.getByText(p0Copy.assistant.clarificationPrompt)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /सुनीता देवी · रमेश · घर 12/ }));
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('120/80');

    // Step 3: Select P01 cleanly via assistant -> grant consent -> verify PatientMemoryCard in Capture -> mutual exclusion with MicControl.
    fireEvent.change(screen.getByLabelText(p0Copy.assistant.typedLabel), { target: { value: 'घर 12 वाली सुनीता को चुनो' } });
    fireEvent.submit(screen.getByLabelText(p0Copy.assistant.typedLabel).closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'चुनें' }));

    fireEvent.click(screen.getByRole('button', { name: 'अनुमति दें' }));
    fireEvent.click(screen.getByText('पिछली मुलाक़ातें देखें'));
    const captureMemory = screen.getByTestId('patient-memory');
    expect(within(captureMemory).getByText(/120 \/ 80/)).toBeVisible();
    expect(within(captureMemory).getByText(/6 महीने/)).toBeVisible();

    // Mutual exclusion: starting Capture MicControl disables Assistant trigger button.
    const assistantTrigger = screen.getByRole('button', { name: p0Copy.assistant.title });
    expect(assistantTrigger).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'बोलना शुरू करें' }));
    expect(assistantTrigger).toBeDisabled();
    await act(async () => {
      h.emitVoice({ status: 'completed', finalText: 'सात महीने, BP 130 by 90, सिर दर्द है, IFA दे दिया, एक हफ्ते बाद follow-up' });
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'निकाली गई जानकारी' })).toBeVisible());

    // Step 4: Confirm required fields; Assistant stays disabled during confirming & opens FinalReview only from eligible optional review.
    fireEvent.click(screen.getByRole('button', { name: 'जानकारी की पुष्टि करें' }));
    expect(screen.getByRole('button', { name: p0Copy.assistant.title })).toBeDisabled();
    for (let i = 0; i < 3; i += 1) {
      const yesBtn = await waitFor(() => {
        const btn = screen.getByRole('button', { name: 'हाँ, सही है' });
        expect(btn).toBeEnabled();
        return btn;
      });
      fireEvent.click(yesBtn);
    }
    expect(screen.getByRole('heading', { name: 'लक्षण और दवा की जाँच' })).toBeVisible();

    // Draft-switch preservation check: going back to Today and selecting P05 via Assistant never discards P01's draft.
    fireEvent.click(screen.getByRole('button', { name: /वापस/ }));
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const draftCmd = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(draftCmd, { target: { value: 'घर 27 वाली सुनीता को चुनो' } });
    fireEvent.submit(draftCmd.closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'चुनें' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'पुराना ड्राफ्ट जारी रखें' }));
    expect(screen.getByTestId('working-draft')).toHaveAttribute('data-beneficiary-id', 'P01');

    // Use Assistant to request Final Review (never auto-finalizes).
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const reviewInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(reviewInput, { target: { value: 'open review' } });
    fireEvent.submit(reviewInput.closest('form')!);
    expect(screen.getByRole('heading', { name: 'अंतिम जाँच' })).toBeVisible();

    // Step 5: FinalReview shows longitudinal BP delta (+10 / +10 vs prior 120/80) -> explicit ack + save.
    const reviewMemory = screen.getByTestId('patient-memory');
    expect(within(reviewMemory).getByText(/\+10 \/ \+10/)).toBeVisible();
    for (const checkbox of screen.getAllByRole('checkbox')) {
      fireEvent.click(checkbox);
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'पुष्टि करके सेव करें' }));
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'मुलाक़ात सेव हो गई।' })).toBeVisible());
    expect(screen.getByRole('button', { name: p0Copy.assistant.title })).toBeDisabled();

    // Step 6: Return to Today -> Briefing reflects 1 saved today & 7 remaining; Claim screen + ANM verification.
    fireEvent.click(screen.getByRole('button', { name: 'आज की सूची पर जाएँ' }));
    expect(screen.getByTestId('briefing-saved-today')).toHaveTextContent('1');
    expect(screen.getByTestId('briefing-list-remaining')).toHaveTextContent('7');

    // Sync completed automatically via remote adapter -> verify via ANM Dashboard.
    await waitFor(() => expect(repository.getSnapshot()?.savedVisits[1]?.syncStatus).toBe('synced'));
    fireEvent.click(screen.getByRole('button', { name: /सेटिंग्स/ }));
    fireEvent.click(screen.getByRole('button', { name: /ANM डेमो/ }));
    expect(screen.queryByRole('button', { name: p0Copy.assistant.title })).not.toBeInTheDocument();
    const flaggedRegion = screen.getByRole('region', { name: /चिह्नित समीक्षा बाकी/ });
    fireEvent.click(within(flaggedRegion).getByRole('button', { name: 'समीक्षा खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: 'सत्यापित करें' }));
    fireEvent.click(screen.getByRole('button', { name: 'ASHA मोड पर लौटें' }));

    // Step 7: Assistant & Claim screen show 2 documentation-ready records matching Today's briefing.
    expect(screen.getByTestId('briefing-monthly-ready')).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const claimInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(claimInput, { target: { value: 'मेरे क्लेम तैयार क्यों नहीं हैं?' } });
    fireEvent.submit(claimInput.closest('form')!);
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent(/सभी 2 दर्ज रिकॉर्ड सत्यापित/);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'दावा' }));
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('2');
    expect(screen.getByTestId('claim-total-claimReady')).toHaveTextContent('2');

    // Stale/revocation guard: revoking consent disables voice consent cleanly without crashing.
    fireEvent.click(screen.getByRole('button', { name: /सेटिंग्स/ }));
    fireEvent.click(screen.getByRole('button', { name: /सहमति वापस लें/ }));
    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    expect(screen.getByText(p0Copy.assistant.consentNeeded)).toBeVisible();
  });
});
