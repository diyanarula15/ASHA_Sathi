import { describe, expect, it, vi } from 'vitest';
import { selectMonthlyClaims } from '../../src/domain/claims';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { processTranscript } from '../../src/domain/process';
import type { Visit } from '../../src/domain/types';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import type { LocalVisitRepository, PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import {
  createSimulatedRemoteAdapter, createSyncRunner, type RemoteVisitAdapter, type SyncAcknowledgment,
} from '../../src/services/sync';

const syncClock = () => new Date('2026-11-27T04:35:00.000Z');

function storageHarness() {
  const store = new Map<string, string>();
  const writes: PersistedSnapshot[] = [];
  let shouldFail: (snapshot: PersistedSnapshot) => boolean = () => false;
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem(key: string, value: string) {
      const proposed = JSON.parse(value) as PersistedSnapshot;
      if (shouldFail(proposed)) throw new Error('Synthetic storage write failure');
      store.set(key, value);
      writes.push(proposed);
    },
  };
  const open = () => createLocalVisitRepository({ storage, clock: fixedClock });
  return { open, writes, storage, failWhen: (test: typeof shouldFail) => { shouldFail = test; } };
}

async function save(repository: LocalVisitRepository, id = 'sync-visit', beneficiaryId = 'P01') {
  const beneficiary = repository.getSnapshot()!.beneficiaries.find((patient) => patient.id === beneficiaryId)!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });
  let state = processTranscript(initializeEngine(draft, `session-${id}`), PRIMARY_TRANSCRIPT, 'sample').state;
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, fixedClock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error('Invalid Phase 5 test input');
  expect(repository.saveDraft({ visit: state.visit, transcriptInput: PRIMARY_TRANSCRIPT,
    submittedTranscript: PRIMARY_TRANSCRIPT, inputMode: 'sample', step: 'review', updatedAt: fixedClock().toISOString() }).ok).toBe(true);
  const receipt = await repository.accept(result.candidate);
  if (!receipt.ok) throw new Error(`Phase 5 test save failed: ${receipt.code}`);
  return receipt.receipt.visit;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const result = new Promise<T>((complete) => { resolve = complete; });
  return { result, resolve };
}

function delayedRemote() {
  const started = deferred<{ visit: Visit; signal?: AbortSignal }>();
  const acknowledgment = deferred<SyncAcknowledgment>();
  const upsert = vi.fn((visit: Visit, signal?: AbortSignal) => {
    started.resolve({ visit, signal });
    return acknowledgment.result;
  });
  return { started: started.result, acknowledge: acknowledgment.resolve, remote: { upsert } };
}

function ack(visit: Visit): SyncAcknowledgment {
  return { visitId: visit.id, revision: visit.revision };
}

describe('durable outbox and simulated synchronization', () => {
  it('retains an offline save after reload, then durably acknowledges the exact immutable revision once', async () => {
    const store = storageHarness();
    const initial = store.open();
    initial.updatePreferences({ simulatedOffline: true });
    const visit = await save(initial);
    const repository = store.open();
    const runner = createSyncRunner({ repository, clock: syncClock, isOnline: () => true });
    expect(repository.getSnapshot()).toMatchObject({
      savedVisits: [{ id: visit.id, syncStatus: 'queued', verificationStatus: 'not_submitted' }],
      outbox: [{ visitId: visit.id, revision: 1, attempts: 0, lastError: null }], remoteVisits: [],
    });
    await runner.run();
    expect(repository.getSnapshot()?.remoteVisits).toEqual([]);
    repository.updatePreferences({ simulatedOffline: false });
    const previousWrites = store.writes.length;
    await runner.run();
    expect(store.writes.slice(previousWrites)).toMatchObject([
      { outbox: [{ visitId: visit.id, attempts: 1 }], remoteVisits: [], savedVisits: [{ syncStatus: 'syncing' }] },
      { outbox: [], remoteVisits: [{ syncStatus: 'synced' }], savedVisits: [{ syncStatus: 'synced' }] },
    ]);
    const persisted = store.open().getSnapshot()!;
    expect(persisted.savedVisits).toEqual([{
      ...visit, syncStatus: 'synced', verificationStatus: 'pending', syncedAt: syncClock().toISOString(),
    }]);
    expect(persisted.remoteVisits).toEqual(persisted.savedVisits);
    const committed = repository.getSnapshot();
    for (let event = 0; event < 3; event += 1) {
      runner.setOnline(false);
      runner.setOnline(true);
      await runner.run();
    }
    expect(repository.getSnapshot()).toBe(committed);
    expect(selectMonthlyClaims(persisted.savedVisits, '2026-11').totals).toMatchObject({
      recorded: 1, syncedPending: 1, claimReady: 0,
    });
  });

  it('uses one active run per repository and processes the FIFO once, including new saves', async () => {
    const repository = storageHarness().open();
    const first = await save(repository, 'visit-b');
    await save(repository, 'visit-a', 'P02');
    const delayed = delayedRemote();
    const order: string[] = [];
    const remote: RemoteVisitAdapter = {
      async upsert(visit, signal) {
        order.push(visit.id);
        return visit.id === first.id ? delayed.remote.upsert(visit, signal) : ack(visit);
      },
    };
    const runner = createSyncRunner({ repository, remote, clock: syncClock });
    const competing = createSyncRunner({ repository, remote, clock: syncClock });
    const state = vi.fn();
    const unsubscribe = runner.subscribe(state);
    const promise = runner.run();
    expect(runner.getState()).toBe(runner.getState());
    expect(runner.run()).toBe(promise);
    expect(competing.run()).toBe(promise);
    await delayed.started;
    await save(repository, 'visit-c');
    delayed.acknowledge(ack(first));
    await promise;
    expect(order).toEqual(['visit-b', 'visit-a', 'visit-c']);
    expect(repository.getSnapshot()?.remoteVisits.map(({ id }) => id)).toEqual(order);
    expect(runner.getState()).toEqual({ running: false, error: null });
    expect(state).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('keeps a failed visit counted once in local claims and lets an explicit retry succeed', async () => {
    const repository = storageHarness().open();
    const visit = await save(repository);
    const remote = createSimulatedRemoteAdapter(repository);
    const upsert = vi.fn<RemoteVisitAdapter['upsert']>().mockRejectedValueOnce(new Error('Offline')).mockImplementation(remote.upsert);
    const runner = createSyncRunner({ repository, remote: { upsert }, clock: syncClock });
    await runner.run();
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(repository.getSnapshot()).toMatchObject({
      savedVisits: [{ ...visit, syncStatus: 'failed' }],
      outbox: [{ visitId: visit.id, revision: 1, attempts: 1, lastError: 'REMOTE_FAILURE' }], remoteVisits: [],
    });
    expect(runner.getState()).toEqual({ running: false, error: 'REMOTE_FAILURE' });
    expect(selectMonthlyClaims(repository.getSnapshot()!.savedVisits, '2026-11').totals).toMatchObject({
      recorded: 1, localQueued: 1, claimReady: 0,
    });
    await runner.run();
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(repository.getSnapshot()).toMatchObject({ outbox: [], remoteVisits: [{ id: visit.id }] });
  });

  it.each([
    { visitId: 'wrong', revision: 1 }, { visitId: 'sync-visit', revision: 2 },
  ])('rejects a wrong acknowledgment %j without changing another visit', async (acknowledgment) => {
    const repository = storageHarness().open();
    await save(repository);
    const runner = createSyncRunner({
      repository, remote: { upsert: vi.fn().mockResolvedValue(acknowledgment) }, clock: syncClock,
    });
    await runner.run();
    expect(repository.getSnapshot()).toMatchObject({
      savedVisits: [{ id: 'sync-visit', syncStatus: 'failed', verificationStatus: 'not_submitted' }],
      outbox: [{ attempts: 1, lastError: 'INVALID_ACKNOWLEDGMENT' }], remoteVisits: [],
    });
  });

  it('acknowledges a repeated identical mock upsert and rejects changed clinical content or flags', async () => {
    const repository = storageHarness().open();
    const visit = await save(repository);
    const remote = createSimulatedRemoteAdapter(repository);
    const runner = createSyncRunner({ repository, remote, clock: syncClock });
    await runner.run();
    const committed = repository.getSnapshot();
    await expect(remote.upsert(visit)).resolves.toEqual(ack(visit));
    await expect(remote.upsert({ ...visit, notes: 'Different notes' })).rejects.toThrow('conflicting');
    await expect(remote.upsert({ ...visit, flags: [] })).rejects.toThrow('conflicting');
    expect(repository.getSnapshot()).toBe(committed);
  });

  it('requeues interrupted syncing records on startup without duplicating a visit', async () => {
    const store = storageHarness();
    const beforeReload = store.open();
    const visit = await save(beforeReload);
    const delayed = delayedRemote();
    const first = createSyncRunner({ repository: beforeReload, remote: delayed.remote, clock: syncClock });
    const inFlight = first.run();
    await delayed.started;
    expect(beforeReload.getSnapshot()?.savedVisits[0]?.syncStatus).toBe('syncing');
    const repository = store.open();
    expect(repository.getSnapshot()).toMatchObject({
      savedVisits: [{ id: visit.id, syncStatus: 'queued' }],
      outbox: [{ attempts: 1, lastError: null }], remoteVisits: [],
    });
    first.cancel();
    await inFlight;
    await createSyncRunner({ repository, clock: syncClock }).run();
    expect(store.open().getSnapshot()).toMatchObject({
      savedVisits: [{ id: visit.id, syncStatus: 'synced' }], outbox: [], remoteVisits: [{ id: visit.id }],
    });
  });

  it.each(['actual', 'simulated', 'cancel'] as const)('requeues on %s interruption and ignores the delayed acknowledgment', async (mode) => {
    const store = storageHarness();
    const repository = store.open();
    const visit = await save(repository);
    const delayed = delayedRemote();
    let actualOnline = true;
    const remote = createSimulatedRemoteAdapter(repository);
    const upsert = vi.fn<RemoteVisitAdapter['upsert']>().mockImplementationOnce(delayed.remote.upsert).mockImplementation(remote.upsert);
    const runner = createSyncRunner({ repository, remote: { upsert }, clock: syncClock, isOnline: () => actualOnline });
    const canceled = runner.run();
    const { signal } = await delayed.started;
    if (mode === 'simulated') repository.updatePreferences({ simulatedOffline: true });
    else if (mode === 'actual') {
      actualOnline = false;
      runner.setOnline(false);
    } else runner.cancel();
    await canceled;
    expect(signal?.aborted).toBe(true);
    expect(runner.getState()).toEqual({ running: false, error: null });
    expect(store.open().getSnapshot()).toMatchObject({
      savedVisits: [{ id: visit.id, syncStatus: 'queued' }],
      outbox: [{ attempts: 1, lastError: null }], remoteVisits: [],
    });
    delayed.acknowledge(ack(visit));
    if (mode !== 'cancel') {
      await runner.run();
      expect(upsert).toHaveBeenCalledTimes(1);
    }
    actualOnline = true;
    runner.setOnline(true);
    repository.updatePreferences({ simulatedOffline: false });
    await runner.run();
    expect(repository.getSnapshot()).toMatchObject({
      savedVisits: [{ id: visit.id, syncStatus: 'synced' }], outbox: [], remoteVisits: [{ id: visit.id }],
    });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('rejects a late acknowledgment after reset even when a new visit reuses the old ID', async () => {
    const store = storageHarness();
    const repository = store.open();
    const visit = await save(repository);
    const delayed = delayedRemote();
    const runner = createSyncRunner({ repository, remote: delayed.remote, clock: syncClock });
    const inFlight = runner.run();
    const { signal } = await delayed.started;
    expect(repository.reset()).toEqual({ ok: true });
    const replacement = await save(repository, visit.id, 'P02');
    delayed.acknowledge(ack(visit));
    await inFlight;
    expect(signal?.aborted).toBe(true);
    expect(store.open().getSnapshot()).toMatchObject({
      savedVisits: [replacement], outbox: [{ visitId: replacement.id, attempts: 0 }], remoteVisits: [],
    });
  });

  it.each([false, true])('retries after an acknowledged snapshot write fails (persistent failure: %s)', async (persistent) => {
    const store = storageHarness();
    const repository = store.open();
    const visit = await save(repository);
    const delayed = delayedRemote();
    const remote = createSimulatedRemoteAdapter(repository);
    const upsert = vi.fn<RemoteVisitAdapter['upsert']>().mockImplementationOnce(delayed.remote.upsert).mockImplementation(remote.upsert);
    const runner = createSyncRunner({ repository, remote: { upsert }, clock: syncClock });
    const inFlight = runner.run();
    await delayed.started;
    store.failWhen((snapshot) => persistent || snapshot.remoteVisits.length > 0);
    delayed.acknowledge(ack(visit));
    await inFlight;
    expect(repository.getSnapshot()).toMatchObject({
      savedVisits: [{ ...visit, syncStatus: persistent ? 'syncing' : 'failed' }],
      outbox: [{ attempts: 1, lastError: persistent ? null : 'STORAGE_WRITE_FAILED' }],
      remoteVisits: [],
    });
    expect(runner.getState()).toEqual({ running: false, error: 'STORAGE_WRITE_FAILED' });
    expect(JSON.parse(store.storage.getItem(STORAGE_KEY)!)).toEqual(repository.getSnapshot());
    store.failWhen(() => false);
    await runner.run();
    expect(store.open().getSnapshot()).toMatchObject({ outbox: [], remoteVisits: [{ id: visit.id }] });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('never invokes the adapter when the syncing marker fails to persist or storage is unhealthy', async () => {
    const store = storageHarness();
    const repository = store.open();
    const visit = await save(repository);
    const remote = { upsert: vi.fn() };
    const runner = createSyncRunner({ repository, remote, clock: syncClock });
    store.failWhen((snapshot) => snapshot.savedVisits.some(({ syncStatus }) => syncStatus === 'syncing'));
    await runner.run();
    expect(remote.upsert).not.toHaveBeenCalled();
    expect(repository.getSnapshot()).toMatchObject({ savedVisits: [visit], outbox: [{ attempts: 0 }], remoteVisits: [] });
    expect(runner.getState()).toEqual({ running: false, error: 'STORAGE_WRITE_FAILED' });

    const unhealthy = createLocalVisitRepository({ storage: {
      getItem: () => '{ broken', setItem: vi.fn(),
    }, clock: fixedClock });
    await createSyncRunner({ repository: unhealthy, remote, clock: syncClock }).run();
    expect(unhealthy.getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
    expect(remote.upsert).not.toHaveBeenCalled();
  });

  it('bounds a stalled adapter, aborts its signal, and leaves the visit retryable', async () => {
    vi.useFakeTimers();
    try {
      const repository = storageHarness().open();
      const visit = await save(repository);
      const delayed = delayedRemote();
      const runner = createSyncRunner({ repository, remote: delayed.remote, clock: syncClock });
      const inFlight = runner.run();
      const { signal } = await delayed.started;
      await vi.advanceTimersByTimeAsync(10_000);
      await inFlight;
      expect(signal?.aborted).toBe(true);
      delayed.acknowledge(ack(visit));
      expect(repository.getSnapshot()).toMatchObject({
        savedVisits: [{ syncStatus: 'failed' }], outbox: [{ attempts: 1, lastError: 'REMOTE_TIMEOUT' }], remoteVisits: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
