import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSyncExternalStore } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PatientMemoryCard } from '../../src/components/PatientMemoryCard';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import {
  compareConfirmedVisits,
  formatPatientMemory,
  selectPatientMemory,
} from '../../src/domain/patientMemory';
import { processTranscript } from '../../src/domain/process';
import type { AncStage, Visit } from '../../src/domain/types';
import { AnmDashboard } from '../../src/features/anm/AnmDashboard';
import { Capture } from '../../src/features/capture/Capture';
import { FinalReview } from '../../src/features/visit-review/FinalReview';
import { VisitHistory } from '../../src/features/visit-review/VisitHistory';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import type { VoiceCapture, VoiceCaptureState } from '../../src/features/voice/contracts';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { setLang } from '../../src/i18n/locale';
import { p0Copy } from '../../src/i18n/p0';
import type { LocalVisitRepository } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';

afterEach(() => {
  setLang('hi');
  vi.restoreAllMocks();
});

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

function makeVoiceMock(speakImpl?: VoiceCapture['speak']): VoiceCapture & { emitRecordingStart: () => void } {
  let state: VoiceCaptureState = {
    availability: 'available',
    recording: null,
    listening: null,
    visit: null,
    failures: 0,
    recoveredText: null,
    recoveredContext: null,
  };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: vi.fn(() => true),
    stop: vi.fn(),
    cancel: vi.fn(),
    speak: speakImpl ?? vi.fn(async () => undefined),
    clearRecovered: vi.fn(),
    emitRecordingStart: () => {
      state = {
        ...state,
        listening: { kind: 'visit_summary' },
        recording: {
          recordingId: 'rec-1',
          status: 'listening',
          finalText: '',
          interimText: '',
          soundDetected: null,
          elapsedMs: 100,
          runCount: 1,
          endReason: null,
          error: null,
        },
      };
      listeners.forEach((listener) => listener());
    },
  };
}

function makeSavedVisit({
  id,
  beneficiaryId,
  stage,
  visitDate,
  savedAt,
  transcript,
  syncStatus = 'queued',
  verified = false,
}: {
  id: string;
  beneficiaryId: string;
  stage?: AncStage;
  visitDate: string;
  savedAt?: string;
  transcript: string;
  syncStatus?: Visit['syncStatus'];
  verified?: boolean;
}): Visit {
  const visitInstant = new Date(`${visitDate}T04:30:00.000Z`);
  const clock = () => new Date(visitInstant);
  const base = createBeneficiaries(fixedClock).find((item) => item.id === beneficiaryId)!;
  const beneficiary = stage ? { ...base, ancStage: stage } : base;
  const draft = createWorkingDraft(beneficiary, { clock, createId: () => id });
  let state = processTranscript(initializeEngine(draft, `session-${id}`), transcript, 'typed').state;
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, clock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, clock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error(`Invalid fixture ${id}`);
  const resolvedSavedAt = savedAt ?? new Date(visitInstant.getTime() + 60_000).toISOString();
  const savedMs = Date.parse(resolvedSavedAt);
  return {
    ...result.candidate.visit,
    status: 'saved',
    savedAt: resolvedSavedAt,
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(savedMs + 60_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(savedMs + 120_000).toISOString() : null,
    verifiedRevision: verified ? 1 : null,
  };
}

async function saveViaRepository(
  repository: LocalVisitRepository,
  controller: VisitController,
  beneficiaryId: string,
  transcript: string,
) {
  const beneficiary = repository.getSnapshot()!.beneficiaries.find((item) => item.id === beneficiaryId)!;
  expect(controller.start(beneficiary, 'declined')).toBe(true);
  if (controller.getSnapshot().phase === 'consent_required') {
    expect(controller.consent('declined', controller.getSnapshot().context!)).toBe(true);
  }
  const ctx = controller.getSnapshot().context!;
  await controller.submitTranscript(transcript, 'typed', ctx);
  controller.continue(ctx);
  for (let i = 0; i < 3; i += 1) {
    controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
  }
  controller.continue(ctx);
  controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx);
  await controller.finalize(ctx);
  expect(controller.getSnapshot().phase).toBe('finalized');
  controller.closeReceipt();
  return repository.getSnapshot()!.savedVisits.at(-1)!;
}

describe('P0-01 patient memory UI and role isolation', () => {
  it('PM-T01: renders isolated memory for P01 (Ramesh) and P05 (Mahesh) in Capture without cross-contamination', () => {
    const beneficiaries = createBeneficiaries(fixedClock);
    const p01 = beneficiaries.find(({ id }) => id === 'P01')!;
    const p05 = beneficiaries.find(({ id }) => id === 'P05')!;
    const savedVisits = [
      makeSavedVisit({
        id: 'p01-v1',
        beneficiaryId: 'P01',
        visitDate: '2026-11-10',
        transcript: '6 mahine, BP 130 by 90, pairon mein soojan, IFA de diya, ek hafte baad follow-up.',
      }),
      makeSavedVisit({
        id: 'p05-v1',
        beneficiaryId: 'P05',
        visitDate: '2026-11-12',
        transcript: '5 mahine, BP 110 by 70, bukhar hai, TT laga, do hafte baad follow-up.',
      }),
    ];

    const controller = createVisitController({ clock: fixedClock });
    controller.start(p01, 'granted');
    const view = render(<Capture snapshot={controller.getSnapshot()} controller={controller} savedVisits={savedVisits} />);
    const p01Card = screen.getByTestId('patient-memory');
    expect(p01Card).toHaveTextContent('130 / 90');
    expect(p01Card).toHaveTextContent('सूजन');
    expect(p01Card).toHaveTextContent('IFA');
    expect(p01Card).not.toHaveTextContent('110 / 70');
    expect(p01Card).not.toHaveTextContent('बुखार');

    controller.discard();
    controller.start(p05, 'granted');
    view.rerender(<Capture snapshot={controller.getSnapshot()} controller={controller} savedVisits={savedVisits} />);
    const p05Card = screen.getByTestId('patient-memory');
    expect(p05Card).toHaveTextContent('110 / 70');
    expect(p05Card).toHaveTextContent('बुखार');
    expect(p05Card).toHaveTextContent('TT');
    expect(p05Card).not.toHaveTextContent('130 / 90');
  });

  it('PM-T02: shows an honest empty state for a first-time beneficiary with no fabricated history', () => {
    const p01 = createBeneficiaries(fixedClock).find(({ id }) => id === 'P01')!;
    const controller = createVisitController({ clock: fixedClock });
    controller.start(p01, 'granted');

    render(<Capture snapshot={controller.getSnapshot()} controller={controller} savedVisits={[]} voice={makeVoiceMock()} />);
    const card = screen.getByTestId('patient-memory');
    expect(card).toHaveTextContent(p0Copy.memory.heading);
    expect(card).toHaveTextContent(p0Copy.memory.firstVisit);
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('PM-T03: shows chronological BP history and exact +10 / +10 delta in FinalReview and VisitHistory', async () => {
    const p01 = createBeneficiaries(fixedClock).find(({ id }) => id === 'P01')!;
    const anc1 = makeSavedVisit({
      id: 'anc1',
      beneficiaryId: 'P01',
      stage: 1,
      visitDate: '2026-09-15',
      transcript: '4 mahine, BP 110 by 70, ek mahine baad follow-up.',
    });
    const anc2 = makeSavedVisit({
      id: 'anc2',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-10-20',
      transcript: '6 mahine, BP 120 by 80, pairon mein soojan, IFA de diya, ek mahine baad follow-up.',
    });
    const future = makeSavedVisit({
      id: 'anc4-future',
      beneficiaryId: 'P01',
      stage: 4,
      visitDate: '2026-12-10',
      transcript: '9 mahine, BP 150 by 100, ek hafte baad follow-up.',
    });

    const controller = createVisitController({ clock: fixedClock });
    controller.start(p01, 'granted');
    const ctx = controller.getSnapshot().context!;
    await controller.submitTranscript('7 mahine, BP 130 by 90, pairon mein soojan, IFA de diya, ek hafte baad follow-up.', 'typed', ctx);
    controller.continue(ctx);
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(ctx);

    const view = render(<FinalReview snapshot={controller.getSnapshot()} controller={controller} savedVisits={[future, anc2, anc1]} />);
    const card = screen.getByTestId('patient-memory');
    expect(card).toHaveTextContent('ANC-2');
    expect(card).toHaveTextContent('120 / 80');
    expect(card).toHaveTextContent('+10 / +10');
    expect(card).toHaveTextContent('110/70');
    expect(card).toHaveTextContent('120/80');
    expect(card).not.toHaveTextContent('150/100');

    setLang('en');
    view.rerender(<FinalReview snapshot={controller.getSnapshot()} controller={controller} savedVisits={[future, anc2, anc1]} />);
    expect(screen.getByTestId('patient-memory')).toHaveTextContent(p0Copy.memory.heading);
    expect(screen.getByTestId('patient-memory')).toHaveTextContent('+10 / +10');
  });

  it('PM-T04: renders unconfirmed BP notice and prior-only symptom warning without claiming absence', () => {
    const p01 = createBeneficiaries(fixedClock).find(({ id }) => id === 'P01')!;
    const prior = makeSavedVisit({
      id: 'v-prior',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-10-20',
      transcript: '6 mahine, BP 120 by 80, pairon mein soojan, IFA de diya, ek mahine baad follow-up.',
    });
    const currentWorking: Visit = {
      ...createWorkingDraft(p01, { clock: fixedClock, createId: () => 'v-curr' }),
      bp: {
        value: { systolic: 130, diastolic: 90 },
        state: 'needs_confirmation',
        source: 'typed',
        evidence: ['BP 130/90'],
        version: 1,
        confirmedVersion: null,
        confirmedAt: null,
      },
    };
    const memory = selectPatientMemory('P01', [prior], '2026-11-27');
    const comparison = compareConfirmedVisits(prior, currentWorking);

    render(<PatientMemoryCard memory={memory} comparison={comparison} />);
    const card = screen.getByTestId('patient-memory');
    expect(card).toHaveTextContent(p0Copy.memory.bpUnconfirmed);
    expect(card).toHaveTextContent(`${p0Copy.memory.symptoms}: ${p0Copy.memory.currentUnknownPrefix} सूजन`);
    expect(card).toHaveTextContent(`${p0Copy.memory.medicines}: ${p0Copy.memory.currentUnknownPrefix} IFA`);
    expect(card).not.toHaveTextContent('+10 / +10');
  });

  it('PM-T05: shows local saved history in VisitHistory/Capture while AnmDashboard sees ONLY synced remoteVisits', async () => {
    let nowMs = fixedClock().getTime();
    const clock = () => new Date(nowMs);
    const storage = memoryStorage();
    const repository = createLocalVisitRepository({ storage, clock });
    const controller = createVisitController({ persistence: repository, clock });

    // Visit 1 saved locally ONLY (not synced)
    const unsyncedPrior = await saveViaRepository(
      repository,
      controller,
      'P01',
      '6 mahine, BP 120 by 80, pairon mein soojan, ek hafte baad follow-up.',
    );

    // Simulate visit 2 saved and synced to remote (bypassing local-first queue for test clarity: sync only visit 2,
    // or mark only visit 2 in remoteVisits via snapshot)
    nowMs += 60_000;
    const secondVisit = await saveViaRepository(
      repository,
      controller,
      'P01',
      '7 mahine, BP 130 by 90, ek hafte baad follow-up.',
    );

    const baseSnap = repository.getSnapshot()!;
    const syncedSecond: Visit = {
      ...secondVisit,
      syncStatus: 'synced',
      syncedAt: new Date(nowMs + 30_000).toISOString(),
      verificationStatus: 'pending',
    };
    const mixedSnapshot = {
      ...baseSnap,
      savedVisits: [unsyncedPrior, syncedSecond],
      remoteVisits: [syncedSecond], // Visit 1 is local-only, NOT synced!
    };

    // ASHA VisitHistory detail for secondVisit sees local unsyncedPrior and +10 / +10 delta
    const historyView = render(
      <VisitHistory
        repositorySnapshot={mixedSnapshot}
        detailId={syncedSecond.id}
        onSelect={vi.fn()}
        sync={{ running: false, error: null }}
        canSync
        onRetry={vi.fn()}
      />,
    );
    const historyMemory = screen.getByTestId('patient-memory');
    expect(historyMemory).toHaveTextContent('120 / 80');
    expect(historyMemory).toHaveTextContent('+10 / +10');
    historyView.unmount();

    // ASHA Capture for a 3rd visit on P01 sees local savedVisits (latest: syncedSecond 130/90)
    const p01 = mixedSnapshot.beneficiaries.find(({ id }) => id === 'P01')!;
    controller.start(p01, 'declined');
    const captureView = render(
      <Capture snapshot={controller.getSnapshot()} controller={controller} savedVisits={mixedSnapshot.savedVisits} />,
    );
    expect(screen.getByTestId('patient-memory')).toHaveTextContent('130 / 90');
    captureView.unmount();
    controller.discard();

    // ANM Dashboard opening syncedSecond MUST NOT see unsyncedPrior!
    render(<AnmDashboard repository={repository} snapshot={mixedSnapshot} onReturn={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'समीक्षा खोलें' }));
    const anmMemory = screen.getByTestId('patient-memory');
    expect(anmMemory).toHaveTextContent(p0Copy.memory.noPriorSynced);
    expect(anmMemory).not.toHaveTextContent('120 / 80');
    expect(within(anmMemory).queryByRole('button')).toBeNull();
  });

  it('PM-T06: updates patient memory cleanly across reload, patient switch/discard, and reset', async () => {
    const storage = memoryStorage();
    const repository = createLocalVisitRepository({ storage, clock: fixedClock });
    const controller = createVisitController({ persistence: repository, clock: fixedClock });
    await saveViaRepository(
      repository,
      controller,
      'P01',
      '6 mahine, BP 120 by 80, pairon mein soojan, ek hafte baad follow-up.',
    );
    await createSyncRunner({
      repository,
      remote: createSimulatedRemoteAdapter(repository),
      clock: fixedClock,
      isOnline: () => true,
    }).run();

    // Simulate full page reload from storage
    const reloadedRepo = createLocalVisitRepository({ storage, clock: fixedClock });
    const reloadedCtrl = createVisitController({ persistence: reloadedRepo, clock: fixedClock });
    const beneficiaries = reloadedRepo.getSnapshot()!.beneficiaries;
    reloadedCtrl.start(beneficiaries.find(({ id }) => id === 'P01')!, 'granted');

    function Harness() {
      const snap = useSyncExternalStore(reloadedCtrl.subscribe, reloadedCtrl.getSnapshot, reloadedCtrl.getSnapshot);
      const repoSnap = useSyncExternalStore(reloadedRepo.subscribe, reloadedRepo.getSnapshot, reloadedRepo.getSnapshot);
      return <Capture snapshot={snap} controller={reloadedCtrl} savedVisits={repoSnap?.savedVisits ?? []} />;
    }

    render(<Harness />);
    expect(screen.getByTestId('patient-memory')).toHaveTextContent('120 / 80');

    // Discard & switch to P05
    act(() => {
      reloadedCtrl.discard();
      reloadedCtrl.start(beneficiaries.find(({ id }) => id === 'P05')!, 'granted');
    });
    expect(screen.getByTestId('patient-memory')).toHaveTextContent(p0Copy.memory.firstVisit);

    // Switch back to P01, then reset repository + controller
    act(() => {
      reloadedCtrl.discard();
      reloadedCtrl.start(beneficiaries.find(({ id }) => id === 'P01')!, 'granted');
    });
    expect(screen.getByTestId('patient-memory')).toHaveTextContent('120 / 80');

    act(() => {
      reloadedCtrl.reset();
      reloadedCtrl.start(beneficiaries.find(({ id }) => id === 'P01')!, 'declined');
      if (reloadedCtrl.getSnapshot().phase === 'consent_required') {
        reloadedCtrl.consent('declined', reloadedCtrl.getSnapshot().context!);
      }
    });
    expect(screen.getByTestId('patient-memory')).toHaveTextContent(p0Copy.memory.firstVisit);
  });

  it('PM-T07: read-aloud calls speak, cancels via stop button/recording/unmount, and never confirms or submits', async () => {
    const user = userEvent.setup();
    let resolveSpeak!: () => void;
    const speak = vi.fn(() => new Promise<void>((resolve) => { resolveSpeak = resolve; }));
    const voice = makeVoiceMock(speak);
    const p01 = createBeneficiaries(fixedClock).find(({ id }) => id === 'P01')!;
    const prior = makeSavedVisit({
      id: 'v-tts',
      beneficiaryId: 'P01',
      visitDate: '2026-11-10',
      transcript: '6 mahine, BP 120 by 80, pairon mein soojan, IFA de diya, ek hafte baad follow-up.',
    });

    const controller = createVisitController({ clock: fixedClock });
    controller.start(p01, 'granted');
    const submitSpy = vi.spyOn(controller, 'submitTranscript');
    const confirmSpy = vi.spyOn(controller, 'confirm');
    const ackSpy = vi.spyOn(controller, 'acknowledge');

    const expectedMemory = selectPatientMemory('P01', [prior], fixedClock().toISOString().slice(0, 10));
    const expectedSpoken = formatPatientMemory(expectedMemory, 'hi').spokenHindi;

    const view = render(
      <Capture snapshot={controller.getSnapshot()} controller={controller} voice={voice} savedVisits={[prior]} />,
    );

    await user.click(screen.getByRole('button', { name: p0Copy.memory.listen }));
    expect(speak).toHaveBeenCalledWith({
      sessionId: controller.getSnapshot().context!.sessionId,
      language: 'hi-IN',
      text: expectedSpoken,
    });
    expect(screen.getByRole('button', { name: p0Copy.memory.stopListening })).toBeInTheDocument();

    // Stop button cancels TTS
    await user.click(screen.getByRole('button', { name: p0Copy.memory.stopListening }));
    expect(voice.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: p0Copy.memory.listen })).toBeInTheDocument();

    // Starting recording resets speaking state
    await user.click(screen.getByRole('button', { name: p0Copy.memory.listen }));
    expect(screen.getByRole('button', { name: p0Copy.memory.stopListening })).toBeInTheDocument();
    act(() => { voice.emitRecordingStart(); });
    expect(screen.getByRole('button', { name: p0Copy.memory.listen })).toBeInTheDocument();

    // Promise settlement resets speaking state, and unmount cancels active TTS
    await user.click(screen.getByRole('button', { name: p0Copy.memory.listen }));
    await act(async () => { resolveSpeak(); });
    expect(screen.getByRole('button', { name: p0Copy.memory.listen })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: p0Copy.memory.listen }));
    const cancelCountBeforeUnmount = (voice.cancel as ReturnType<typeof vi.fn>).mock.calls.length;
    view.unmount();
    expect(voice.cancel).toHaveBeenCalledTimes(cancelCountBeforeUnmount + 1);

    expect(submitSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(ackSpy).not.toHaveBeenCalled();
  });
});
