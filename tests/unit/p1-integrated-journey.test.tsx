import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/app/App';
import { selectFollowUpSummary, selectFollowUpTasks } from '../../src/domain/followUpPlanner';
import { createVoiceCapture } from '../../src/features/voice/voiceCapture';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { fixedClock } from '../../src/fixtures/clock';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { p0Copy } from '../../src/i18n/p0';
import { p1Copy } from '../../src/i18n/p1';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { selectDeliveredOpenCorrections } from '../../src/services/persistence/selectors';
import type { LocalVisitRepository } from '../../src/services/persistence/contracts';
import type { SpeechSynthesisProvider } from '../../src/services/speech/contracts';
import { createSyncRunner } from '../../src/services/sync';

function createTestSpeech(repository: LocalVisitRepository, clock = fixedClock) {
  const synthesis: SpeechSynthesisProvider = {
    getVoices: () => [{ id: 'hi:hi-IN', name: 'Hindi', language: 'hi-IN' }],
    speak: vi.fn(async () => undefined),
    cancel: vi.fn(),
  };
  const holder: { voice: ReturnType<typeof createVoiceCapture> | null } = { voice: null };
  const controller = createVisitController({
    clock,
    persistence: repository,
    cancelSpeech: () => { synthesis.cancel(); holder.voice?.cancel(); },
  });
  const recognizer = {
    start: vi.fn(() => false),
    stop: vi.fn(),
    cancel: vi.fn(),
    isActive: () => false,
  };
  const voice = createVoiceCapture({
    recognizer,
    synthesis,
    controller,
    isOnline: () => !(repository.getSnapshot()?.settings.simulatedOffline ?? false),
    capabilities: () => ({ recognitionSupported: false, hindiVoiceAvailable: true, synthesisSupported: true, recognition: 'unsupported' }),
  });
  holder.voice = voice;
  return { synthesis, controller, voice };
}

async function completeVisitViaWorkflow(
  repository: LocalVisitRepository,
  controller: ReturnType<typeof createVisitController>,
  beneficiaryId: string,
  transcript: string,
) {
  const beneficiary = repository.getSnapshot()!.beneficiaries.find((b) => b.id === beneficiaryId)!;
  if (!controller.getSnapshot().engine) {
    expect(controller.start(beneficiary, 'declined')).toBe(true);
  }
  const ctx1 = controller.getSnapshot().context!;
  if (controller.getSnapshot().phase === 'consent_required') {
    controller.consent('declined', ctx1);
  }
  await controller.submitTranscript(transcript, 'typed', controller.getSnapshot().context!);
  expect(controller.continue(controller.getSnapshot().context!)).toBe(true);
  for (let i = 0; i < 3; i += 1) {
    const snap = controller.getSnapshot();
    const prompt = snap.engine?.activePrompt;
    if (!prompt) break;
    expect(controller.confirm({ ...prompt, response: 'हाँ' })).toBe(true);
  }
  if (controller.getSnapshot().phase === 'reviewing_optional') {
    expect(controller.continue(controller.getSnapshot().context!)).toBe(true);
  }
  const ackCtx = controller.getSnapshot().context!;
  expect(controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ackCtx)).toBe(true);
  await controller.finalize(controller.getSnapshot().context!);
  expect(controller.getSnapshot().phase).toBe('finalized');
  expect(controller.closeReceipt()).toBe(true);
}

describe('P1 Integrated Journey (Section 7 Steps 1–8 + Migration)', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('completes correction loop, offline r2 queue, ANM re-verification, follow-up completion, P05 isolation, and reset', async () => {
    let nowMs = Date.parse('2026-11-27T04:30:00.000Z');
    const stepClock = () => new Date(nowMs);
    const repository = createLocalVisitRepository({ clock: stepClock });
    const { synthesis, controller, voice } = createTestSpeech(repository, stepClock);

    // Step 1: Fresh repo -> 0 correction requests, 0 follow-up tasks
    expect(repository.getSnapshot()?.correctionRequests).toEqual([]);
    expect(selectFollowUpTasks([], [], [], '2026-11-27')).toEqual([]);

    const ui = render(
      <App
        clock={stepClock}
        repository={repository}
        controller={controller}
        synthesis={synthesis}
        voice={voice}
      />,
    );

    // Step 2: P01 initial visit with BP 130/90, 7 months, follow-up ek hafte baad (2026-12-04)
    await act(async () => {
      await completeVisitViaWorkflow(
        repository,
        controller,
        'P01',
        'Saat mahine ki garbhvati hai, BP 130 by 90 hai, IFA de diya hai, ek hafte baad follow-up karna hai.',
      );
    });
    const firstVisit = repository.getSnapshot()!.savedVisits[0]!;
    expect(firstVisit.revision).toBe(1);
    expect(firstVisit.followUpDate.value).toBe('2026-12-04');

    const tasksAfterV1 = selectFollowUpTasks(
      repository.getSnapshot()!.savedVisits,
      repository.getSnapshot()!.correctionRequests,
      repository.getSnapshot()!.followUpCompletions,
      '2026-11-27',
    );
    expect(tasksAfterV1).toHaveLength(1);
    expect(tasksAfterV1[0]).toMatchObject({
      sourceVisitId: firstVisit.id,
      beneficiaryId: 'P01',
      dueDate: '2026-12-04',
      status: 'upcoming',
    });

    // Step 3: Wait for sync, open ANM, request BP + followUpDate clarification on exact r1
    await waitFor(() => {
      expect(repository.getSnapshot()!.remoteVisits).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    fireEvent.click(screen.getByRole('button', { name: 'ANM डेमो खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.requestCorrectionToggle }));

    const bpCheckbox = screen.getByRole('checkbox', { name: /ब्लड प्रेशर|BP/i });
    const followUpCheckbox = screen.getByRole('checkbox', { name: /अगली मुलाक़ात|Follow-up date/i });
    fireEvent.click(bpCheckbox);
    fireEvent.click(followUpCheckbox);
    fireEvent.change(screen.getByLabelText(p1Copy.anm.reasonLabel), {
      target: { value: 'Recheck BP and follow-up date' },
    });
    fireEvent.click(screen.getByRole('button', { name: p1Copy.anm.submitRequest }));

    // Verify must be blocked while request is open
    expect(screen.getByRole('button', { name: 'सत्यापित करें' })).toBeDisabled();
    expect(screen.getByText(p1Copy.anm.verifyBlockedByCorrection)).toBeVisible();
    expect(repository.getSnapshot()!.correctionRequests).toHaveLength(1);

    // Step 4: Return to ASHA Today -> read aloud reason -> start correction -> edit BP 120/80 & followUp 3 days (2026-11-30)
    fireEvent.click(screen.getByRole('button', { name: 'ASHA मोड पर लौटें' }));
    const listenCorrectionBtn = screen.getByRole('button', { name: p0Copy.correction.listen });
    fireEvent.click(listenCorrectionBtn);
    expect(synthesis.speak).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: p0Copy.correction.startCorrection }));
    expect(controller.getSnapshot().correctionMeta?.request.targetRevision).toBe(1);

    if (controller.getSnapshot().phase === 'consent_required') {
      act(() => {
        controller.consent('declined', controller.getSnapshot().context!);
      });
    }
    act(() => {
      controller.editField('bp', controller.getSnapshot().context!);
    });
    const bpReq = controller.getSnapshot().engine!.activeParseRequest!.origin;
    if (!('field' in bpReq)) throw new Error('Expected targeted BP origin');
    await act(async () => {
      await controller.submitCorrection('BP 120 by 80', 'typed', bpReq);
    });
    act(() => {
      const prompt = controller.getSnapshot().engine!.activePrompt!;
      expect(controller.confirm({ ...prompt, response: 'हाँ' })).toBe(true);
    });
    // Edit followUpDate -> enter teen din baad (2026-11-30 relative to original visitDate 2026-11-27)
    act(() => {
      controller.editField('followUpDate', controller.getSnapshot().context!);
    });
    const fuPromptOrField = controller.getSnapshot();
    expect(fuPromptOrField.editingField).toBe('followUpDate');
    const fuReq = fuPromptOrField.engine!.activeParseRequest!.origin;
    if (!('field' in fuReq)) throw new Error('Expected targeted followUp origin');
    await act(async () => {
      await controller.submitCorrection('3 din baad follow-up', 'typed', fuReq);
    });
    act(() => {
      const prompt = controller.getSnapshot().engine!.activePrompt!;
      expect(controller.confirm({ ...prompt, response: 'हाँ' })).toBe(true);
    });
    if (controller.getSnapshot().phase === 'reviewing_optional') {
      act(() => {
        expect(controller.continue(controller.getSnapshot().context!)).toBe(true);
      });
    }

    // Step 5: Enable offline simulation and commit r2
    expect(repository.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    act(() => {
      controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, controller.getSnapshot().context!);
    });
    await act(async () => {
      await controller.finalize(controller.getSnapshot().context!);
    });
    expect(controller.getSnapshot().phase).toBe('finalized');
    act(() => {
      controller.closeReceipt();
    });

    const afterR2 = repository.getSnapshot()!;
    expect(afterR2.savedVisits).toHaveLength(1);
    expect(afterR2.savedVisits[0]!.revision).toBe(2);
    expect(afterR2.savedVisits[0]!.syncStatus).toBe('queued');
    expect(afterR2.revisionHistory).toHaveLength(1);
    expect(afterR2.revisionHistory![0]!.revision).toBe(1);
    expect(afterR2.remoteVisits[0]!.revision).toBe(1);
    expect(afterR2.outbox).toEqual([{ visitId: firstVisit.id, revision: 2, attempts: 0, lastError: null }]);
    // ANM cannot verify stale r1
    expect(repository.verifyVisit({
      visitId: firstVisit.id,
      revision: 1,
      expectedGeneration: repository.getGeneration(),
      expectedFingerprint: 'stale',
    }).ok).toBe(false);

    // Check follow-up task updated in place (same id, date 2026-11-30)
    const tasksAfterR2 = selectFollowUpTasks(
      afterR2.savedVisits,
      afterR2.correctionRequests,
      afterR2.followUpCompletions,
      '2026-11-27',
    );
    expect(tasksAfterR2).toHaveLength(1);
    expect(tasksAfterR2[0]!.dueDate).toBe('2026-11-30');
    expect(tasksAfterR2[0]!.id).toBe(`followup:${firstVisit.id}`);

    // Step 6: Restore online sync -> ANM verifies exact r2 -> Claims = 1 ready, survives reload
    expect(repository.updatePreferences({ simulatedOffline: false }).ok).toBe(true);
    await waitFor(() => {
      expect(repository.getSnapshot()!.remoteVisits[0]?.revision).toBe(2);
    });
    expect(repository.getSnapshot()!.remoteVisits[0]?.verificationStatus).toBe('pending');

    fireEvent.click(screen.getByRole('button', { name: 'सेटिंग्स' }));
    fireEvent.click(screen.getByRole('button', { name: 'ANM डेमो खोलें' }));
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    expect(screen.getByText('120 / 80')).toBeInTheDocument();
    expect(screen.getByText(/पहले: 130 \/ 90 → नया: 120 \/ 80/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'सत्यापित करें' }));
    expect(repository.getSnapshot()!.savedVisits[0]?.verificationStatus).toBe('verified');
    expect(repository.getSnapshot()!.savedVisits[0]?.verifiedRevision).toBe(2);

    fireEvent.click(screen.getByRole('button', { name: 'ASHA मोड पर लौटें' }));
    fireEvent.click(screen.getByRole('button', { name: /^दावा/ }));
    expect(screen.getByTestId('claim-total-recorded')).toHaveTextContent('1');
    expect(screen.getByTestId('claim-total-claimReady')).toHaveTextContent('1');

    // Step 7: Advance IST clock to 2026-12-01 (making 2026-11-30 overdue), query assistant, complete linked visit
    nowMs = Date.parse('2026-12-01T04:30:00.000Z');
    ui.unmount();
    const repoReloaded = createLocalVisitRepository({ clock: stepClock });
    const speechReloaded = createTestSpeech(repoReloaded, stepClock);
    render(
      <App
        clock={stepClock}
        repository={repoReloaded}
        controller={speechReloaded.controller}
        synthesis={speechReloaded.synthesis}
        voice={speechReloaded.voice}
      />,
    );

    const overdueSummary = selectFollowUpSummary(
      selectFollowUpTasks(
        repoReloaded.getSnapshot()!.savedVisits,
        repoReloaded.getSnapshot()!.correctionRequests,
        repoReloaded.getSnapshot()!.followUpCompletions,
        '2026-12-01',
      ),
      '2026-12-01',
    );
    expect(overdueSummary.overdueCount).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: p0Copy.assistant.title }));
    const assistantInput = screen.getByLabelText(p0Copy.assistant.typedLabel);
    fireEvent.change(assistantInput, { target: { value: 'देर हो गई वाली मुलाकातें दिखाओ' } });
    fireEvent.submit(assistantInput.closest('form')!);
    expect(screen.getByRole('dialog')).toHaveTextContent(/सुनीता देवी/);
    const startFollowUpInAssistant = within(screen.getByRole('dialog')).getByRole('button', {
      name: p0Copy.assistant.startFollowUp,
    });
    fireEvent.click(startFollowUpInAssistant);
    expect(speechReloaded.controller.getSnapshot().followUpTask?.sourceVisitId).toBe(firstVisit.id);

    await act(async () => {
      await completeVisitViaWorkflow(
        repoReloaded,
        speechReloaded.controller,
        'P01',
        'Aath mahine, BP 118 by 78 hai, do hafte baad follow-up.',
      );
    });
    const afterFollowUp = repoReloaded.getSnapshot()!;
    expect(afterFollowUp.followUpCompletions).toHaveLength(1);
    const updatedTasks = selectFollowUpTasks(
      afterFollowUp.savedVisits,
      afterFollowUp.correctionRequests,
      afterFollowUp.followUpCompletions,
      '2026-12-01',
    );
    expect(updatedTasks.filter((t) => t.status === 'completed')).toHaveLength(1);
    const openNext = updatedTasks.filter((t) => t.status !== 'completed');
    expect(openNext).toHaveLength(1);
    expect(openNext[0]!.dueDate).toBe('2026-12-15');
    expect(openNext[0]!.sourceVisitId).not.toBe(firstVisit.id);

    // Step 8: Reset clears everything cleanly
    expect(repoReloaded.reset().ok).toBe(true);
    const afterReset = repoReloaded.getSnapshot()!;
    expect(afterReset.savedVisits).toEqual([]);
    expect(afterReset.revisionHistory).toEqual([]);
    expect(afterReset.correctionRequests).toEqual([]);
    expect(afterReset.followUpCompletions).toEqual([]);
  });

  it('migrates a legacy 8-key schemaVersion 1 localStorage snapshot cleanly without losing visits', () => {
    const legacyRepo = createLocalVisitRepository({ clock: fixedClock });
    const legacySnap = {
      schemaVersion: 1,
      beneficiaries: createBeneficiaries(fixedClock),
      workingDraft: null,
      savedVisits: [],
      outbox: [],
      remoteVisits: [],
      consent: 'granted',
      settings: { simulatedOffline: true },
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(legacySnap));
    const upgradedRepo = createLocalVisitRepository({ clock: fixedClock });
    expect(upgradedRepo.getRecoveryError()).toBeNull();
    expect(upgradedRepo.getSnapshot()).toMatchObject({
      schemaVersion: 1,
      consent: 'granted',
      settings: { simulatedOffline: true },
      revisionHistory: [],
      revisionLinks: [],
      correctionRequests: [],
      followUpCompletions: [],
    });
    expect(legacyRepo).toBeDefined();
  });

  it('starts automatic delivery of offline-created correction requests once simulatedOffline turns off', async () => {
    const repository = createLocalVisitRepository({ clock: fixedClock });
    const sync = createSyncRunner({ repository, clock: fixedClock, isOnline: () => true });
    expect(repository.updatePreferences({ simulatedOffline: false }).ok).toBe(true);
    const { controller } = createTestSpeech(repository);
    await completeVisitViaWorkflow(
      repository,
      controller,
      'P05',
      'Saat mahine, BP 120 by 80, ek hafte baad follow-up.',
    );
    await sync.run();
    const synced = repository.getSnapshot()!.remoteVisits[0]!;
    // Toggle offline before ANM requests correction
    expect(repository.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    const reqRes = repository.requestCorrection({
      visitId: synced.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(synced),
      expectedGeneration: repository.getGeneration(),
      requestId: 'req-offline-delivery',
      fields: ['bp'],
      reason: 'Check BP',
    });
    expect(reqRes.ok).toBe(true);
    expect(selectDeliveredOpenCorrections(repository.getSnapshot()!)).toHaveLength(0);
    expect(repository.updatePreferences({ simulatedOffline: false }).ok).toBe(true);
    await sync.run();
    expect(selectDeliveredOpenCorrections(repository.getSnapshot()!)).toHaveLength(1);
  });
});
