import { describe, expect, it, vi } from 'vitest';
import { prepareRecordFinalization } from '../../src/domain/process';
import { selectMonthlyClaims } from '../../src/domain/claims';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { selectClaimInputs, selectPendingReviewVisits } from '../../src/services/persistence/selectors';
import type { Visit } from '../../src/domain/types';

function harness() {
  const records = new Map<string, string>();
  let failing = false;
  let instant = fixedClock().getTime();
  const clock = () => new Date(instant);
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      if (failing) throw new Error('injected storage failure');
      records.set(key, value);
    }),
  };
  const open = () => {
    const repository = createLocalVisitRepository({ storage, clock });
    const cancelSpeech = vi.fn();
    const controller = createVisitController({ persistence: repository, clock, cancelSpeech });
    return { repository, controller, cancelSpeech };
  };
  return { open, records, storage, clock, fail: (value: boolean) => { failing = value; }, time: (value: string) => { instant = Date.parse(value); } };
}
type Boot = ReturnType<ReturnType<typeof harness>['open']>;
const context = (controller: VisitController) => controller.getSnapshot().context!;
const snapshot = (boot: Boot) => boot.repository.getSnapshot()!;
async function candidate(boot: Boot, patient = 'P01', text = PRIMARY_TRANSCRIPT) {
  const controller = boot.controller;
  expect(controller.start(snapshot(boot).beneficiaries.find(({ id }) => id === patient)!)).toBe(true);
  if (controller.getSnapshot().phase === 'consent_required') expect(controller.consent('declined', context(controller))).toBe(true);
  await controller.submitTranscript(text, 'sample', context(controller));
  expect(controller.continue(context(controller))).toBe(true);
  for (let i = 0; i < 3; i += 1) expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
  expect(controller.continue(context(controller))).toBe(true);
  expect(controller.acknowledge({ identity: true, optional: true, notes: true, record: true }, context(controller))).toBe(true);
  const result = prepareRecordFinalization(controller.getSnapshot().engine!);
  if (!result.ok) throw new Error('fixture failed finalization');
  return result.candidate;
}
async function saved(boot: Boot, patient = 'P01', text = PRIMARY_TRANSCRIPT) {
  const current = await candidate(boot, patient, text);
  const result = await boot.repository.accept(current);
  expect(result.ok).toBe(true);
  return snapshot(boot).savedVisits.at(-1)!;
}
async function synced(boot: Boot, clock = fixedClock) {
  await saved(boot);
  await createSyncRunner({ repository: boot.repository, remote: createSimulatedRemoteAdapter(boot.repository), clock, isOnline: () => true }).run();
  return snapshot(boot).savedVisits[0]!;
}
function request(boot: Boot, visit: Visit) {
  return { visitId: visit.id, revision: visit.revision, expectedGeneration: boot.repository.getGeneration(), expectedFingerprint: getVerificationFingerprint(visit) };
}
const counters = (boot: Boot, month = '2026-11') => selectMonthlyClaims(selectClaimInputs(snapshot(boot)), month).totals;

describe('Phase 6 independent targeted Phase 5 corrections', () => {
  for (const abandon of ['discard', 'reset', 'other patient'] as const) {
    it(`rejects an exact valid candidate after ${abandon} without any mutation`, async () => {
      const boot = harness().open();
      const current = await candidate(boot);
      if (abandon === 'reset') expect(boot.controller.reset()).toBe(true);
      else {
        expect(boot.controller.discard()).toBe(true);
        if (abandon === 'other patient') expect(boot.controller.start(snapshot(boot).beneficiaries.find(({ id }) => id === 'P05')!)).toBe(true);
      }
      const before = snapshot(boot);
      expect((await boot.repository.accept(current)).ok).toBe(false);
      expect(snapshot(boot)).toBe(before);
    });
  }
  it('rejects altered clinical content, accepts its active draft, and retries an already saved candidate harmlessly', async () => {
    const boot = harness().open();
    const original = await candidate(boot);
    expect(boot.controller.editNotes('new persisted content', context(boot.controller))).toBe(true);
    const before = snapshot(boot);
    expect((await boot.repository.accept(original)).ok).toBe(false);
    expect(snapshot(boot)).toBe(before);
    expect(boot.controller.acknowledge({ identity: true, optional: true, notes: true, record: true }, context(boot.controller))).toBe(true);
    const next = prepareRecordFinalization(boot.controller.getSnapshot().engine!);
    if (!next.ok) throw new Error('fixture');
    expect(await boot.repository.accept(next.candidate)).toMatchObject({ ok: true, duplicate: false });
    const committed = snapshot(boot);
    expect(await boot.repository.accept(next.candidate)).toMatchObject({ ok: true, duplicate: true });
    expect(snapshot(boot)).toBe(committed);
    expect(committed.savedVisits).toHaveLength(1);
    expect(committed.outbox).toHaveLength(1);
    boot.repository.reset();
    expect((await boot.repository.accept(next.candidate)).ok).toBe(false);
    expect(snapshot(boot).savedVisits).toHaveLength(0);
  });
  it('failed revocation cancels speech, remains retryable, and cannot restore live consent on reload', async () => {
    const storage = harness();
    const boot = storage.open();
    boot.controller.start(snapshot(boot).beneficiaries[0]!);
    expect(boot.controller.consent('granted', context(boot.controller))).toBe(true);
    storage.fail(true);
    expect(boot.controller.revokeConsent()).toBe(false);
    expect(boot.cancelSpeech).toHaveBeenCalled();
    expect(boot.controller.getSnapshot()).toMatchObject({ consent: 'unknown', persistenceError: 'CONSENT_WRITE_FAILED' });
    expect(JSON.parse(storage.records.get(STORAGE_KEY)!).consent).toBe('granted');
    expect(storage.open().controller.getSnapshot().consent).toBe('unknown');
    await boot.controller.submitTranscript(PRIMARY_TRANSCRIPT, 'browser', context(boot.controller));
    expect(boot.controller.getSnapshot().engine!.visit.transcript).toBe('');
    expect(boot.controller.consent('declined', context(boot.controller))).toBe(false);
    expect(boot.controller.getSnapshot().consent).toBe('declined');
    await boot.controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', context(boot.controller));
    expect(boot.controller.getSnapshot().phase).toBe('extracted');
    expect(boot.controller.getSnapshot().engine!.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(boot.controller.getSnapshot().persistenceError).not.toBeNull();
    storage.fail(false);
    expect(boot.controller.retryPersistence()).toBe(true);
    expect(storage.open().repository.getSnapshot()?.consent).toBe('declined');
  });
});

describe('Phase 6 independent verification transaction FR-14 / I15 / E02', () => {
  it('P6-01/02/12/13/14/15/29/39/40 commits both copies once, preserves clinical payload and flags, and survives reload', async () => {
    const storage = harness();
    const boot = storage.open();
    const pending = await synced(boot);
    const before = structuredClone(pending);
    const writes = storage.storage.setItem.mock.calls.length;
    storage.time('2026-11-27T07:00:00.000Z');
    const input = request(boot, pending);
    expect(boot.repository.verifyVisit(input)).toMatchObject({ ok: true, duplicate: false });
    expect(storage.storage.setItem.mock.calls).toHaveLength(writes + 1);
    const verified = snapshot(boot).savedVisits[0]!;
    expect(snapshot(boot).remoteVisits).toEqual([verified]);
    expect({ ...verified, verificationStatus: before.verificationStatus, verifiedAt: before.verifiedAt, verifiedRevision: before.verifiedRevision }).toEqual(before);
    expect(verified.flags.map(({ code }) => code)).toContain('BP_REVIEW');
    expect(verified.verifiedRevision).toBe(verified.revision);
    expect(counters(boot)).toMatchObject({ recorded: 1, verified: 1, claimReady: 1, syncedPending: 0 });
    storage.time('2026-11-28T07:00:00.000Z');
    expect(boot.repository.verifyVisit(input)).toMatchObject({ ok: true, duplicate: true, visit: { verifiedAt: verified.verifiedAt } });
    expect(storage.storage.setItem.mock.calls).toHaveLength(writes + 1);
    expect(snapshot(storage.open())).toEqual(snapshot(boot));
    expect(counters(storage.open())).toEqual(counters(boot));
  });
  it('P6-03/04 rejects wrong revision, unknown identity and forged detail fingerprint without publishing', async () => {
    const boot = harness().open();
    const pending = await synced(boot);
    const initial = snapshot(boot);
    for (const patch of [{ revision: 2 }, { visitId: 'unknown' }, { expectedFingerprint: 'forged' }]) {
      expect(boot.repository.verifyVisit({ ...request(boot, pending), ...patch }).ok).toBe(false);
      expect(snapshot(boot)).toBe(initial);
      expect(counters(boot).claimReady).toBe(0);
    }
  });
  it('P6-05/06/07/16 rejects queued, failed and working visits; no synchronization means no ANM or claims', async () => {
    const boot = harness().open();
    const current = await candidate(boot);
    expect(boot.repository.verifyVisit(request(boot, current.visit)).ok).toBe(false);
    expect(counters(boot).recorded).toBe(0);
    await boot.repository.accept(current);
    const queued = snapshot(boot).savedVisits[0]!;
    expect(boot.repository.verifyVisit(request(boot, queued)).ok).toBe(false);
    expect(selectPendingReviewVisits(snapshot(boot))).toEqual([]);
    const runner = createSyncRunner({ repository: boot.repository, remote: { upsert: async () => { throw new Error('injected sync failure'); } }, clock: fixedClock, isOnline: () => true });
    await runner.run();
    const failed = snapshot(boot).savedVisits[0]!;
    expect(failed.syncStatus).toBe('failed');
    expect(boot.repository.verifyVisit(request(boot, failed)).ok).toBe(false);
    expect(counters(boot)).toMatchObject({ recorded: 1, localQueued: 1, claimReady: 0 });
  });
  it('P6-08 storage failure preserves exact pending snapshot and counts, then an explicit retry commits once', async () => {
    const storage = harness();
    const boot = storage.open();
    const pending = await synced(boot);
    const before = snapshot(boot);
    const raw = storage.records.get(STORAGE_KEY);
    const listener = vi.fn();
    boot.repository.subscribe(listener);
    storage.fail(true);
    expect(boot.repository.verifyVisit(request(boot, pending))).toMatchObject({ ok: false });
    expect(snapshot(boot)).toBe(before);
    expect(storage.records.get(STORAGE_KEY)).toBe(raw);
    expect(listener).not.toHaveBeenCalled();
    expect(counters(boot).claimReady).toBe(0);
    storage.fail(false);
    expect(boot.repository.verifyVisit(request(boot, pending))).toMatchObject({ ok: true, duplicate: false });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(counters(boot).claimReady).toBe(1);
  });
  it('P6-09 rejects a clock before synchronization and an invalid clock without mutation', async () => {
    const storage = harness();
    const boot = storage.open();
    const pending = await synced(boot);
    const before = snapshot(boot);
    for (const time of ['2026-11-26T04:30:00.000Z', 'invalid']) {
      storage.time(time);
      expect(boot.repository.verifyVisit(request(boot, pending)).ok).toBe(false);
      expect(snapshot(boot)).toBe(before);
    }
  });
  it('P6-10 rejects a captured request after reset without recreating either copy', async () => {
    const boot = harness().open();
    const input = request(boot, await synced(boot));
    expect(boot.repository.reset().ok).toBe(true);
    const reset = snapshot(boot);
    expect(boot.repository.verifyVisit(input)).toMatchObject({ ok: false });
    expect(snapshot(boot)).toBe(reset);
    expect(snapshot(boot).remoteVisits).toEqual([]);
    expect(counters(boot).recorded).toBe(0);
  });
  it('P6-11 rejects missing remote copies, mismatching content and divergent verification metadata on recovery', async () => {
    const storage = harness();
    const boot = storage.open();
    const input = request(boot, await synced(boot));
    const good = structuredClone(snapshot(boot));
    for (const mutate of [
      (state: PersistedSnapshot) => ({ ...state, remoteVisits: [] }),
      (state: PersistedSnapshot) => ({ ...state, remoteVisits: [{ ...state.remoteVisits[0]!, notes: 'changed remotely' }] }),
      (state: PersistedSnapshot) => ({ ...state, remoteVisits: [{ ...state.remoteVisits[0]!, verificationStatus: 'verified', verifiedRevision: 1, verifiedAt: fixedClock().toISOString() }] }),
    ]) {
      const raw = JSON.stringify(mutate(good));
      storage.records.set(STORAGE_KEY, raw);
      const corrupt = storage.open();
      expect(corrupt.repository.getSnapshot()).toBeNull();
      expect(corrupt.repository.verifyVisit(input).ok).toBe(false);
      expect(storage.records.get(STORAGE_KEY)).toBe(raw);
    }
  });
  it('adversarial: generic sync transaction cannot verify either copy', async () => {
    const boot = harness().open();
    const pending = await synced(boot);
    const verified: Visit = { ...pending, verificationStatus: 'verified', verifiedAt: fixedClock().toISOString(), verifiedRevision: 1 };
    const before = snapshot(boot);
    expect(boot.repository.transaction((state) => ({ ...state, savedVisits: [verified], remoteVisits: [verified] }))).toMatchObject({ ok: false });
    expect(snapshot(boot)).toBe(before);
    const results = await Promise.all([Promise.resolve().then(() => boot.repository.verifyVisit(request(boot, pending))), Promise.resolve().then(() => boot.repository.verifyVisit(request(boot, pending)))]);
    expect(results.map((result) => result.ok && result.duplicate).sort()).toEqual([false, true]);
    expect(counters(boot).claimReady).toBe(1);
  });
  it('adversarial: a stale repository cannot overwrite a newer stored snapshot during verification', async () => {
    const storage = harness();
    const old = storage.open();
    const pending = await synced(old);
    const current = storage.open();
    expect(current.repository.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    const raw = storage.records.get(STORAGE_KEY);
    const before = snapshot(old);
    expect(old.repository.verifyVisit(request(old, pending))).toMatchObject({ ok: false, code: 'STORAGE_CHANGED' });
    expect(snapshot(old)).toBe(before);
    expect(storage.records.get(STORAGE_KEY)).toBe(raw);
    expect(counters(storage.open()).claimReady).toBe(0);
    expect(snapshot(storage.open()).settings.simulatedOffline).toBe(true);
  });
});

describe('Phase 6 independent derived claims FR-15 / I17', () => {
  it('P6-24/25/26/27/28/30/31/32/33/36/37/38 derives stages and all states, ignores drafts, discloses conflicts and counts duplicates once', async () => {
    const boot = harness().open();
    expect(counters(boot)).toEqual({ recorded: 0, localQueued: 0, syncedPending: 0, verified: 0, claimReady: 0, amount: null });
    const source = await saved(boot);
    const variations = ([1, 2, 3, 4] as const).map((ancStage, index): Visit => ({ ...source, id: `stage-${ancStage}`, ancStage, syncStatus: index < 2 ? index ? 'failed' : 'syncing' : 'synced', syncedAt: index < 2 ? null : source.savedAt, verificationStatus: index === 3 ? 'verified' : index === 2 ? 'pending' : 'not_submitted', verifiedRevision: index === 3 ? 1 : null, verifiedAt: index === 3 ? source.savedAt : null }));
    const summary = selectMonthlyClaims([...variations, ...variations], source.visitDate.slice(0, 7));
    expect(summary.totals).toEqual({ recorded: 4, localQueued: 2, syncedPending: 1, verified: 1, claimReady: 1, amount: null });
    for (const stage of [1, 2, 3, 4] as const) expect(summary.byStage[stage].recorded).toBe(1);
    expect(summary.totals.recorded).toBe(summary.totals.localQueued + summary.totals.syncedPending + summary.totals.verified);
    expect(summary.totals.claimReady).toBe(summary.totals.verified);
    expect(selectMonthlyClaims([{ ...source, status: 'working' }], '2026-11').totals.recorded).toBe(0);
    const invalidRevision = { ...variations[3]!, verifiedRevision: 2 };
    expect(selectMonthlyClaims([invalidRevision], '2026-11').totals).toMatchObject({ recorded: 1, syncedPending: 1, claimReady: 0 });
    expect(selectMonthlyClaims([source, { ...source, notes: 'conflicting content' }], '2026-11')).toMatchObject({ totals: { recorded: 0 }, excludedVisitIds: [source.id] });
    expect(source.syncStatus).toBe('queued');
    expect(counters(boot)).toMatchObject({ recorded: 1, localQueued: 1, claimReady: 0 });
  });
  it('P6-34/35 keeps each visit in its IST calendar month when sync and verification occur later', async () => {
    const storage = harness();
    storage.time('2026-11-30T18:29:00.000Z');
    const november = storage.open();
    await saved(november);
    november.controller.discard();
    storage.time('2026-11-30T18:31:00.000Z');
    await saved(november, 'P05', 'Aath mahine, BP 120 by 80, teen din baad follow-up.');
    expect(snapshot(november).savedVisits.map(({ visitDate }) => visitDate)).toEqual(['2026-11-30', '2026-12-01']);
    storage.time('2027-01-02T00:00:00.000Z');
    await createSyncRunner({ repository: november.repository, remote: createSimulatedRemoteAdapter(november.repository), clock: storage.clock, isOnline: () => true }).run();
    for (const visit of snapshot(november).savedVisits) expect(november.repository.verifyVisit(request(november, visit)).ok).toBe(true);
    expect(counters(november, '2026-11')).toMatchObject({ recorded: 1, verified: 1, claimReady: 1 });
    expect(counters(november, '2026-12')).toMatchObject({ recorded: 1, verified: 1, claimReady: 1 });
    expect(counters(november, '2027-01').recorded).toBe(0);
  });
});
