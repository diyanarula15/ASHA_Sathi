import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import type { Clock } from '../../src/domain/clock';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { prepareRecordFinalization, processTranscript } from '../../src/domain/process';
import type { VisitController } from '../../src/features/visit-workflow/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import type { LocalVisitRepository, PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import { createSimulatedRemoteAdapter, createSyncRunner, type RemoteVisitAdapter } from '../../src/services/sync';

const ACK = { identity: true, optional: true, record: true, notes: true };

/** Shared key-value store with injectable write failures; a second instance over the same store models a second tab. */
function createStore() {
  const values = new Map<string, string>();
  const harness = {
    values,
    failWrites: false,
    storage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (harness.failWrites) throw new DOMException('Injected quota failure', 'QuotaExceededError');
        values.set(key, value);
      },
    },
    persisted: () => JSON.parse(values.get(STORAGE_KEY)!) as PersistedSnapshot,
  };
  return harness;
}

function tab(store: ReturnType<typeof createStore>, clock: Clock = fixedClock) {
  const repository = createLocalVisitRepository({ storage: store.storage, clock });
  const controller = createVisitController({ clock, persistence: repository });
  return { repository, controller };
}

type Tab = ReturnType<typeof tab>;
const ctx = (controller: VisitController) => controller.getSnapshot().context!;
const confirmActive = (controller: VisitController) => {
  expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
};

async function reachReview(t: Tab, patientId = 'P01') {
  const { controller, repository } = t;
  const patient = repository.getSnapshot()!.beneficiaries.find((item) => item.id === patientId)!;
  expect(controller.start(patient)).toBe(true);
  if (controller.getSnapshot().phase === 'consent_required') {
    expect(controller.consent('declined', ctx(controller))).toBe(true);
  }
  await controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctx(controller));
  expect(controller.continue(ctx(controller))).toBe(true);
  for (let index = 0; index < 3; index += 1) confirmActive(controller);
  expect(controller.continue(ctx(controller))).toBe(true);
  expect(controller.getSnapshot().phase).toBe('review');
}

function acknowledge(controller: VisitController) {
  expect(controller.acknowledge(ACK, ctx(controller))).toBe(true);
}

function currentCandidate(controller: VisitController) {
  const prepared = prepareRecordFinalization(controller.getSnapshot().engine!);
  if (!prepared.ok) throw new Error('Expected a validated current record');
  return prepared.candidate;
}

/** Builds a validated finalization candidate directly from the domain (no controller). */
function reviewedCandidate(id: string, beneficiaryId = 'P01') {
  const beneficiary = createBeneficiaries(fixedClock).find((item) => item.id === beneficiaryId)!;
  const draft = createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });
  let state = processTranscript(initializeEngine(draft, `session-${id}`), PRIMARY_TRANSCRIPT, 'sample').state;
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  state = acknowledgeFinalReview(state, ACK, fixedClock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error('Expected a validated fixture');
  return result.candidate;
}

describe('P5 closing QA: gap coverage for IDs without a direct existing test', () => {
  it('P5-13 duplicate-name patients P01 and P05 never share a draft, transcript or BP', async () => {
    const store = createStore();
    const t = tab(store);
    const patient = (id: string) => t.repository.getSnapshot()!.beneficiaries.find((item) => item.id === id)!;
    expect(patient('P01').name).toBe(patient('P05').name);
    expect(t.controller.start(patient('P01'))).toBe(true);
    expect(t.controller.consent('declined', ctx(t.controller))).toBe(true);
    await t.controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctx(t.controller));
    const p01Draft = ctx(t.controller).draftId;

    expect(t.controller.start(patient('P05'))).toBe(false);
    expect(t.controller.discard()).toBe(true);
    expect(t.controller.start(patient('P05'))).toBe(true);
    expect(t.controller.getSnapshot()).toMatchObject({ beneficiary: { id: 'P05' }, transcriptInput: '', submittedTranscript: '' });
    expect(t.controller.getSnapshot().engine!.visit).toMatchObject({ beneficiaryId: 'P05', bp: { value: null } });
    expect(ctx(t.controller).draftId).not.toBe(p01Draft);
    expect(store.persisted().workingDraft).toMatchObject({ visit: { beneficiaryId: 'P05', bp: { value: null } }, transcriptInput: '' });
  });

  it('P5-26 reload after a durable save restores no draft and a repeated accept yields the same single record', async () => {
    const store = createStore();
    const first = tab(store);
    await reachReview(first);
    acknowledge(first.controller);
    const candidate = currentCandidate(first.controller);
    await first.controller.finalize(ctx(first.controller));
    const id = first.controller.getSnapshot().receipt!.visit.id;

    const second = tab(store);
    expect(second.controller.getSnapshot()).toMatchObject({ phase: 'idle', context: null });
    expect(second.repository.getSnapshot()).toMatchObject({ workingDraft: null, outbox: [{ visitId: id }] });
    expect(await second.repository.accept(candidate)).toMatchObject({ ok: true, duplicate: true, receipt: { visit: { id } } });
    expect(store.persisted().savedVisits.map((visit) => visit.id)).toEqual([id]);
    expect(store.persisted().outbox).toHaveLength(1);
  });
});

describe('P5 closing QA: independent retests of the two late fixes', () => {
  it('retest (a) same tab: an older candidate is rejected after a newer optional confirmation time is persisted', async () => {
    const store = createStore();
    const t = tab(store);
    await reachReview(t);
    acknowledge(t.controller);
    const older = currentCandidate(t.controller);
    const draft = t.repository.getSnapshot()!.workingDraft!;
    const later = new Date(fixedClock().getTime() + 60_000).toISOString();
    const symptoms = draft.visit.symptoms;
    expect(symptoms.state).toBe('needs_confirmation');
    const newer = {
      ...draft, updatedAt: later,
      visit: { ...draft.visit, symptoms: { ...symptoms, state: 'confirmed' as const, confirmedVersion: symptoms.version, confirmedAt: later } },
    };
    expect(t.repository.saveDraft(newer)).toEqual({ ok: true });
    const before = t.repository.getSnapshot();
    expect(await t.repository.accept(older)).toEqual({ ok: false, code: 'DRAFT_CONFLICT' });
    expect(t.repository.getSnapshot()).toBe(before);
    expect(store.persisted().workingDraft?.visit.symptoms.confirmedAt).toBe(later);
    expect(store.persisted().savedVisits).toHaveLength(0);
  });

  it('retest (b) controller retry after a failed final save succeeds and keeps the first optional confirmation time', async () => {
    const store = createStore();
    let time = fixedClock().getTime();
    const clock: Clock = () => new Date(time);
    const t = tab(store, clock);
    await reachReview(t);
    acknowledge(t.controller);
    const firstConfirmedAt = t.controller.getSnapshot().engine!.visit.symptoms.confirmedAt;
    expect(firstConfirmedAt).not.toBeNull();

    store.failWrites = true;
    await t.controller.finalize(ctx(t.controller));
    expect(t.controller.getSnapshot()).toMatchObject({ phase: 'review', error: 'REPOSITORY_FAILED', receipt: null });
    store.failWrites = false;

    time += 1000;
    expect(t.controller.editNotes('Retry note after storage recovered', ctx(t.controller))).toBe(true);
    time += 1000;
    acknowledge(t.controller);
    expect(t.controller.getSnapshot().engine!.visit.symptoms.confirmedAt).toBe(firstConfirmedAt);
    await t.controller.finalize(ctx(t.controller));

    expect(t.controller.getSnapshot()).toMatchObject({ phase: 'finalized', error: null });
    expect(t.controller.getSnapshot().receipt).toMatchObject({ storage: 'localStorage', visit: { notes: 'Retry note after storage recovered' } });
    expect(store.persisted().savedVisits).toHaveLength(1);
    expect(store.persisted().savedVisits[0]!.symptoms.confirmedAt).toBe(firstConfirmedAt);
    expect(store.persisted().workingDraft).toBeNull();
  });

  it('retest (b) after reload the restored draft can be finalized with one save and no duplicate outbox item', async () => {
    const store = createStore();
    let time = fixedClock().getTime();
    const clock: Clock = () => new Date(time);
    const first = tab(store, clock);
    await reachReview(first);
    acknowledge(first.controller);
    store.failWrites = true;
    await first.controller.finalize(ctx(first.controller));
    store.failWrites = false;

    time += 5000;
    const second = tab(store, clock);
    expect(second.controller.continue(ctx(second.controller))).toBe(true);
    for (let index = 0; index < 3; index += 1) confirmActive(second.controller);
    expect(second.controller.continue(ctx(second.controller))).toBe(true);
    acknowledge(second.controller);
    await second.controller.finalize(ctx(second.controller));
    expect(second.controller.getSnapshot().phase).toBe('finalized');
    expect(store.persisted()).toMatchObject({ workingDraft: null, savedVisits: [{ syncStatus: 'queued' }] });
    expect(store.persisted().outbox).toHaveLength(1);
  });
});

describe('P5 closing QA: adversarial source-level probes', () => {
  it('DEFECT: S0 a stale second-tab repository instance must not overwrite a visit committed by another instance', async () => {
    const store = createStore();
    const tabA = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    const tabB = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    expect(await acceptReviewed(tabB, 'visit-from-b')).toMatchObject({ ok: true, duplicate: false });
    expect(store.persisted().savedVisits.map((visit) => visit.id)).toEqual(['visit-from-b']);

    tabA.updatePreferences({ simulatedOffline: true });
    expect(store.persisted().savedVisits.map((visit) => visit.id)).toEqual(['visit-from-b']);
    expect(store.persisted().outbox.map((item) => item.visitId)).toEqual(['visit-from-b']);
  });

  it('DEFECT: S0 retest (a) across tabs: an older candidate must not overwrite a newer draft that a second tab persisted', async () => {
    const store = createStore();
    const tabA = tab(store);
    await reachReview(tabA);
    acknowledge(tabA.controller);
    const older = currentCandidate(tabA.controller);

    const tabB = tab(store);
    const restored = tabB.repository.getSnapshot()!.workingDraft!;
    expect(restored.visit.id).toBe(older.visit.id);
    const newer = { ...restored, updatedAt: fixedClock().toISOString(),
      visit: { ...restored.visit, notes: 'Newer note written by the second tab' } };
    expect(tabB.repository.saveDraft(newer)).toEqual({ ok: true });

    const result = await tabA.repository.accept(older);
    expect(result.ok).toBe(false);
    expect(store.persisted().workingDraft?.visit.notes).toBe('Newer note written by the second tab');
    expect(store.persisted().savedVisits).toHaveLength(0);
  });

  it('FIXED (3): S1 a transient failure of the startup requeue write hides valid saved visits behind reset-only recovery', async () => {
    const store = createStore();
    const repository = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    expect(await acceptReviewed(repository, 'visit-sync')).toMatchObject({ ok: true });
    expect(repository.transaction((snapshot) => ({
      ...snapshot,
      savedVisits: snapshot.savedVisits.map((visit) => ({ ...visit, syncStatus: 'syncing' as const })),
      outbox: snapshot.outbox.map((item) => ({ ...item, attempts: 1 })),
    }))).toEqual({ ok: true });

    store.failWrites = true;
    const reopened = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    expect(reopened.getRecoveryError()).toBe('STORAGE_WRITE_FAILED');
    expect(reopened.getSnapshot()?.savedVisits.map((visit) => visit.id)).toEqual(['visit-sync']);
  });

  it('DEFECT: S1 a failed consent revocation shown as revoked in session reverts to granted after reload', async () => {
    const store = createStore();
    const t = tab(store);
    const patient = t.repository.getSnapshot()!.beneficiaries[0]!;
    expect(t.controller.start(patient)).toBe(true);
    expect(t.controller.consent('granted', ctx(t.controller))).toBe(true);

    store.failWrites = true;
    expect(t.controller.revokeConsent()).toBe(false);
    expect(t.controller.getSnapshot()).toMatchObject({ consent: 'unknown', persistenceError: 'CONSENT_WRITE_FAILED' });
    store.failWrites = false;

    const reloaded = tab(store);
    expect(reloaded.controller.getSnapshot().consent).toBe('unknown');
  });

  it('accepts only candidates that pass the domain finalization gate (tampered acknowledgement or identity)', async () => {
    const store = createStore();
    const repository = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    const candidate = reviewedCandidate('visit-tamper');
    const tampered = [
      { ...candidate, acknowledgement: { ...candidate.acknowledgement!, identity: false } },
      { ...candidate, acknowledgement: { ...candidate.acknowledgement!, recordKey: 'forged-record-key' } },
      { ...candidate, identity: { ...candidate.identity, beneficiaryId: 'P02' } },
    ];
    for (const attempt of tampered) {
      expect(await repository.accept(attempt as typeof candidate)).toMatchObject({ ok: false });
    }
    expect(store.persisted().savedVisits).toHaveLength(0);
  });

  it('rejects contradictory synchronization status combinations through the validating transaction', () => {
    const store = createStore();
    const repository = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    return acceptReviewed(repository, 'visit-status').then(() => {
      const before = repository.getSnapshot();
      const badFailedNoError = (snapshot: PersistedSnapshot) => ({
        ...snapshot,
        savedVisits: snapshot.savedVisits.map((visit) => ({ ...visit, syncStatus: 'failed' as const })),
        outbox: snapshot.outbox.map((item) => ({ ...item, attempts: 1, lastError: null })),
      });
      const badSyncingNoAttempt = (snapshot: PersistedSnapshot) => ({
        ...snapshot,
        savedVisits: snapshot.savedVisits.map((visit) => ({ ...visit, syncStatus: 'syncing' as const })),
        outbox: snapshot.outbox.map((item) => ({ ...item, attempts: 0 })),
      });
      for (const update of [badFailedNoError, badSyncingNoAttempt]) {
        expect(repository.transaction(update)).toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
      }
      expect(repository.getSnapshot()).toBe(before);
    });
  });

  it('rejects duplicate outbox entries, orphan remote copies and runtime objects in the persisted snapshot', async () => {
    const store = createStore();
    const repository = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    await acceptReviewed(repository, 'visit-dup');
    const before = repository.getSnapshot();
    const visit = before!.savedVisits[0]!;
    expect(repository.transaction((snapshot) => ({ ...snapshot, outbox: [...snapshot.outbox, snapshot.outbox[0]!] })))
      .toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
    expect(repository.transaction((snapshot) => ({ ...snapshot, remoteVisits: [visit] })))
      .toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
    expect(repository.saveDraft({
      visit: { ...createWorkingDraft(createBeneficiaries(fixedClock)[1]!, { clock: fixedClock, createId: () => 'visit-runtime' }),
        activePrompt: { promptId: 1 } } as never,
      transcriptInput: '', submittedTranscript: '', inputMode: 'typed', step: 'capture', updatedAt: fixedClock().toISOString(),
    })).toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
    expect(repository.getSnapshot()).toBe(before);
    expect(store.persisted().outbox).toHaveLength(1);
  });

  it('keeps a sync run from mutating state after reset (late remote acknowledgement is dropped)', async () => {
    const store = createStore();
    const repository = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    await acceptReviewed(repository, 'visit-late');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const remoteBase = createSimulatedRemoteAdapter(repository);
    const remote: RemoteVisitAdapter = { upsert: async (visit, signal) => { await gate; return remoteBase.upsert(visit, signal); } };
    const runner = createSyncRunner({ repository, remote, clock: fixedClock });
    const inFlight = runner.run();
    await waitUntil(() => repository.getSnapshot()?.savedVisits[0]?.syncStatus === 'syncing');
    expect(repository.reset()).toEqual({ ok: true });
    release();
    await inFlight;
    expect(store.persisted()).toMatchObject({ savedVisits: [], outbox: [], remoteVisits: [] });
  });
});

/** Polls a condition on microtasks without relying on timers. */
async function waitUntil(condition: () => boolean) {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(condition()).toBe(true);
}

function acceptReviewed(repository: LocalVisitRepository, id: string) {
  const candidate = reviewedCandidate(id);
  expect(repository.saveDraft({ visit: candidate.visit, transcriptInput: PRIMARY_TRANSCRIPT,
    submittedTranscript: PRIMARY_TRANSCRIPT, inputMode: 'sample', step: 'review', updatedAt: fixedClock().toISOString() }).ok).toBe(true);
  return repository.accept(candidate);
}
