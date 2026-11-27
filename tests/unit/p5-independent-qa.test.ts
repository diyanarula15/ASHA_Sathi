import { describe, expect, it, vi } from 'vitest';
import { selectMonthlyClaims } from '../../src/domain/claims';
import { prepareRecordFinalization } from '../../src/domain/process';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import type { VisitController, VisitControllerDependencies } from '../../src/features/visit-workflow/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import {
  selectClaimInputs, selectFailedVisits, selectPendingReviewVisits, selectQueuedVisits, selectRemoteVisits, selectSavedVisits,
} from '../../src/services/persistence/selectors';
import { createSimulatedRemoteAdapter, createSyncRunner, type SyncAcknowledgment } from '../../src/services/sync';

const ACK = { identity: true, optional: true, record: true, notes: true };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function harness() {
  const stored = new Map([['other-app:key', 'retain']]);
  let reject: (snapshot: PersistedSnapshot) => boolean = () => false;
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      if (reject(JSON.parse(value) as PersistedSnapshot)) throw new DOMException('Quota', 'QuotaExceededError');
      stored.set(key, value);
    }),
  };
  const open = (deps: VisitControllerDependencies = {}) => {
    const repository = createLocalVisitRepository({ storage, clock: deps.clock ?? fixedClock });
    const controller = createVisitController({ clock: fixedClock, ...deps, persistence: repository });
    return { repository, controller };
  };
  return { stored, storage, open, failWhen: (rule: typeof reject) => { reject = rule; } };
}

type Boot = ReturnType<ReturnType<typeof harness>['open']>;
const context = (controller: VisitController) => controller.getSnapshot().context!;
const committed = (boot: Boot) => boot.repository.getSnapshot()!;

function selectPatient(boot: Boot, id = 'P01') {
  expect(boot.controller.start(committed(boot).beneficiaries.find((patient) => patient.id === id)!)).toBe(true);
  if (boot.controller.getSnapshot().phase === 'consent_required') {
    expect(boot.controller.consent('declined', context(boot.controller))).toBe(true);
  }
}

function confirmRequired(controller: VisitController) {
  for (let progress = 0; progress < 3; progress += 1) {
    expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
  }
}

async function reachReview(boot: Boot) {
  const { controller } = boot;
  selectPatient(boot);
  await controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', context(controller));
  expect(controller.continue(context(controller))).toBe(true);
  confirmRequired(controller);
  expect(controller.continue(context(controller))).toBe(true);
  expect(controller.getSnapshot().phase).toBe('review');
}

function acknowledge(controller: VisitController) {
  expect(controller.acknowledge(ACK, context(controller))).toBe(true);
}

function currentCandidate(controller: VisitController) {
  const prepared = prepareRecordFinalization(controller.getSnapshot().engine!);
  if (!prepared.ok) throw new Error('Expected exact current acknowledged record');
  return prepared.candidate;
}

describe('Phase 5 independent repository and controller adversarial checks', () => {
  it('rejects an internally valid finalization candidate superseded by a later persisted edit', async () => {
    const { open } = harness();
    const boot = open();
    await reachReview(boot);
    acknowledge(boot.controller);
    const stale = currentCandidate(boot.controller);
    expect(boot.controller.editNotes('Updated after acknowledgment', context(boot.controller))).toBe(true);

    const before = committed(boot);
    expect(before.workingDraft?.visit.notes).toBe('Updated after acknowledgment');
    expect((await boot.repository.accept(stale)).ok).toBe(false);
    expect(committed(boot)).toBe(before);
    acknowledge(boot.controller);
    await boot.controller.finalize(context(boot.controller));
    expect(boot.controller.getSnapshot().receipt?.visit.notes).toBe('Updated after acknowledgment');
  });

  it('never promotes an unacknowledged final review and keeps a quota-failed save recoverable', async () => {
    const storage = harness();
    const boot = storage.open();
    await reachReview(boot);
    await boot.controller.finalize(context(boot.controller));
    expect(boot.controller.getSnapshot()).toMatchObject({ phase: 'review', error: 'FINALIZATION_BLOCKED', receipt: null });
    const before = storage.stored.get(STORAGE_KEY);
    acknowledge(boot.controller);
    const listener = vi.fn();
    boot.repository.subscribe(listener);
    storage.failWhen((snapshot) => snapshot.savedVisits.length > 0);
    await boot.controller.finalize(context(boot.controller));
    expect(boot.controller.getSnapshot()).toMatchObject({ phase: 'review', error: 'REPOSITORY_FAILED', receipt: null });
    expect(committed(boot)).toMatchObject({ savedVisits: [], outbox: [], remoteVisits: [] });
    expect(listener).not.toHaveBeenCalled();
    expect(storage.stored.get(STORAGE_KEY)).toBe(before);

    storage.failWhen(() => false);
    const recovered = storage.open();
    const controller = recovered.controller;
    expect(controller.getSnapshot().engine?.visit.bp).toMatchObject({ state: 'needs_confirmation', confirmedAt: null });
    await controller.finalize(context(controller));
    expect(committed(recovered).savedVisits).toHaveLength(0);
    expect(controller.continue(context(controller))).toBe(true);
    confirmRequired(controller);
    expect(controller.continue(context(controller))).toBe(true);
    acknowledge(controller);
    const finalContext = context(controller);
    await Promise.all([controller.finalize(finalContext), controller.finalize(finalContext)]);
    expect(controller.getSnapshot().receipt?.visit.id).toBe(finalContext.draftId);
    expect(storage.open().repository.get(finalContext.draftId)?.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(committed(recovered).outbox).toHaveLength(1);
  });

  it('retries a failed save with a later final acknowledgment while preserving optional confirmation timestamps', async () => {
    const storage = harness();
    let time = fixedClock().getTime();
    const boot = storage.open({ clock: () => new Date(time) });
    await reachReview(boot);
    acknowledge(boot.controller);
    const original = currentCandidate(boot.controller);
    storage.failWhen((snapshot) => snapshot.savedVisits.length > 0);
    await boot.controller.finalize(context(boot.controller));
    expect(boot.controller.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(committed(boot).workingDraft?.visit.symptoms.state).toBe('needs_confirmation');

    time += 1000;
    acknowledge(boot.controller);
    const retry = currentCandidate(boot.controller);
    expect(retry.acknowledgement.acknowledgedAt).not.toBe(original.acknowledgement.acknowledgedAt);
    expect(retry.visit.symptoms.confirmedAt).toBe(original.visit.symptoms.confirmedAt);
    storage.failWhen(() => false);
    await boot.controller.finalize(context(boot.controller));
    expect(boot.controller.getSnapshot().phase).toBe('finalized');
    expect(storage.open().repository.count()).toBe(1);
  });

  it('keeps a committed record when discard supersedes the continuation waiting for its receipt', async () => {
    const storage = harness();
    const boot = storage.open();
    await reachReview(boot);
    acknowledge(boot.controller);
    const id = context(boot.controller).draftId;
    const result = boot.controller.finalize(context(boot.controller));
    expect(committed(boot).savedVisits[0]?.id).toBe(id);
    expect(boot.controller.getSnapshot().phase).toBe('finalizing');
    expect(boot.controller.discard()).toBe(true);
    selectPatient(boot, 'P02');
    await result;
    expect(boot.controller.getSnapshot().receipt).toBeNull();
    expect(boot.controller.getSnapshot().engine?.visit).toMatchObject({ beneficiaryId: 'P02', transcript: '', bp: { value: null } });
    expect(storage.open().repository.get(id)?.visit.beneficiaryId).toBe('P01');
  });

  it('leaves only seed state when reset supersedes a pending parse and a durable finalization receipt', async () => {
    const storage = harness();
    const parse = deferred<void>();
    const parsing = storage.open({ parser: {
      full(text, ctx) { return parse.promise.then(() => parseVisit(text, ctx)); },
      targeted: parseTargetedField,
    } });
    selectPatient(parsing);
    const submitted = parsing.controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', context(parsing.controller));
    expect(parsing.controller.reset()).toBe(true);
    parse.resolve();
    await submitted;
    expect(parsing.controller.getSnapshot().engine).toBeNull();

    const finalizing = storage.open();
    await reachReview(finalizing);
    acknowledge(finalizing.controller);
    const saving = finalizing.controller.finalize(context(finalizing.controller));
    expect(committed(finalizing).savedVisits).toHaveLength(1);
    expect(finalizing.controller.reset()).toBe(true);
    await saving;
    expect(finalizing.controller.getSnapshot()).toMatchObject({ phase: 'idle', receipt: null, consent: 'unknown' });
    expect(committed(storage.open())).toMatchObject({
      workingDraft: null, savedVisits: [], outbox: [], remoteVisits: [], consent: 'unknown', settings: { simulatedOffline: false },
    });
    expect(committed(storage.open()).beneficiaries).toHaveLength(8);
    expect(storage.stored.get('other-app:key')).toBe('retain');
  });

  it('projects claims only from committed visits as a delayed write failure is retried', async () => {
    const storage = harness();
    const boot = storage.open();
    expect(boot.repository.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    await reachReview(boot);
    const initial = committed(boot);
    expect(initial.workingDraft).not.toBeNull();
    expect([selectSavedVisits(initial), selectClaimInputs(initial), selectQueuedVisits(initial), selectFailedVisits(initial),
      selectRemoteVisits(initial), selectPendingReviewVisits(initial)]).toEqual([[], [], [], [], [], []]);

    acknowledge(boot.controller);
    await boot.controller.finalize(context(boot.controller));
    const visit = committed(boot).savedVisits[0]!;
    const totals = () => selectMonthlyClaims(selectClaimInputs(committed(boot)), visit.visitDate.slice(0, 7)).totals;
    const pending = deferred<SyncAcknowledgment>();
    const preflight = createSimulatedRemoteAdapter(boot.repository);
    const remote = { upsert: vi.fn(preflight.upsert).mockImplementationOnce(() => pending.promise) };
    const runner = createSyncRunner({ repository: boot.repository, remote, clock: fixedClock, isOnline: () => true });

    await runner.run();
    expect(remote.upsert).not.toHaveBeenCalled();
    expect(selectQueuedVisits(committed(boot))).toHaveLength(1);
    expect(totals()).toMatchObject({ recorded: 1, localQueued: 1, syncedPending: 0, claimReady: 0 });
    boot.repository.updatePreferences({ simulatedOffline: false });
    const syncing = runner.run();
    expect(runner.run()).toBe(syncing);
    await vi.waitFor(() => expect(remote.upsert).toHaveBeenCalledTimes(1));
    storage.failWhen((snapshot) => snapshot.remoteVisits.length > 0);
    pending.resolve({ visitId: visit.id, revision: visit.revision });
    await syncing;
    expect(selectRemoteVisits(committed(boot))).toHaveLength(0);
    expect(selectFailedVisits(committed(boot))).toHaveLength(1);
    expect(totals()).toMatchObject({ recorded: 1, localQueued: 1, syncedPending: 0, claimReady: 0 });

    storage.failWhen(() => false);
    await runner.run();
    await runner.run();
    expect(remote.upsert).toHaveBeenCalledTimes(2);
    expect(selectPendingReviewVisits(committed(boot))).toHaveLength(1);
    expect(selectQueuedVisits(committed(boot))).toHaveLength(0);
    expect(totals()).toMatchObject({ recorded: 1, localQueued: 0, syncedPending: 1, verified: 0, claimReady: 0 });
    expect(committed(storage.open())).toEqual(committed(boot));
  });

  it('rejects remote or audio injection through public snapshot transactions', async () => {
    const storage = harness();
    const boot = storage.open();
    await reachReview(boot);
    acknowledge(boot.controller);
    await boot.controller.finalize(context(boot.controller));
    const baseline = committed(boot);
    const original = baseline.savedVisits[0]!;
    const remote = { ...original, syncStatus: 'synced', syncedAt: fixedClock().toISOString(), verificationStatus: 'pending' } as const;
    const withAudio = { ...original, audio: [10, 20] };
    expect(Object.isFrozen(original.bp.value)).toBe(true);
    for (const transaction of [
      (snapshot: PersistedSnapshot) => ({ ...snapshot, savedVisits: [remote], outbox: [], remoteVisits: [remote] }),
      (snapshot: PersistedSnapshot) => ({ ...snapshot, savedVisits: [withAudio] }),
      (snapshot: PersistedSnapshot) => ({ ...snapshot, savedVisits: [{ ...original, transcript: 'changed' }] }),
    ]) {
      expect(boot.repository.transaction(transaction)).toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
      expect(committed(boot)).toBe(baseline);
    }
    expect(storage.stored.get(STORAGE_KEY)).not.toMatch(/"(audio|recordingId|activePrompt|confirmationReceipts|activeParseRequest)"/);
  });
});
