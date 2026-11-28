import { describe, expect, it, vi } from 'vitest';
import { selectMonthlyClaims } from '../../src/domain/claims';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation,
  type FinalizationCandidate,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { prepareRecordFinalization, processTranscript } from '../../src/domain/process';
import type { Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import type { LocalVisitRepository, PersistedWorkingDraft } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';

const savedClock = () => new Date('2026-11-27T04:31:00.000Z');
const patients = createBeneficiaries(fixedClock);
const acknowledgement = { identity: true, optional: true, record: true, notes: true };

function draftFor(id = 'visit-one', patientId = 'P01') {
  const patient = patients.find((value) => value.id === patientId)!;
  return createWorkingDraft(patient, { clock: fixedClock, createId: () => id });
}

function preparedFor(id = 'visit-one', transcript = PRIMARY_TRANSCRIPT, session = 'session-one') {
  const parsed = processTranscript(initializeEngine(draftFor(id), session), transcript, 'sample');
  let state = parsed.state;
  for (const field of REQUIRED_FIELD_ORDER) {
    const prompting = beginConfirmation(state, field);
    state = respondToConfirmation(prompting, { ...prompting.activePrompt!, response: 'हाँ' }, fixedClock).state;
  }
  const acknowledged = acknowledgeFinalReview(state, acknowledgement, fixedClock);
  const result = prepareRecordFinalization(acknowledged);
  if (!result.ok) throw new Error('Expected a validated fixture');
  const working: PersistedWorkingDraft = {
    visit: state.visit, transcriptInput: transcript, submittedTranscript: transcript,
    inputMode: 'sample', step: 'review', updatedAt: fixedClock().toISOString(),
  };
  return { working, parsed, acknowledged, candidate: result.candidate };
}

function storageHarness() {
  const records = new Map<string, string>();
  const getItem = vi.fn((key: string) => records.get(key) ?? null);
  let failWrite = false;
  const setItem = vi.fn((key: string, value: string) => {
    if (failWrite) throw new DOMException('Quota reached', 'QuotaExceededError');
    records.set(key, value);
  });
  const storage = { getItem, setItem };
  const open = (clock = savedClock) => createLocalVisitRepository({ storage, clock });
  return { records, open, getItem, setItem, setFailWrite: (value: boolean) => { failWrite = value; } };
}

describe('Phase 5 localStorage repository', () => {
  it('initializes eight synthetic beneficiaries once and restores the same fixture due dates', () => {
    const storage = storageHarness();
    const first = storage.open(fixedClock);
    expect(first.getSnapshot()?.beneficiaries).toEqual(patients);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const later = storage.open(() => new Date('2026-12-15T01:00:00Z'));
    expect(later.getSnapshot()).toEqual(first.getSnapshot());
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('commits the validated record, its outbox item and matching draft removal in one write before notifying', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, working } = preparedFor();
    expect(repository.saveDraft(working)).toEqual({ ok: true });
    storage.setItem.mockClear();
    const observed = vi.fn(() => JSON.parse(storage.records.get(STORAGE_KEY)!));
    repository.subscribe(observed);
    const result = await repository.accept(candidate);
    expect(result).toMatchObject({ ok: true, duplicate: false, receipt: {
      storage: 'localStorage', finalizedAt: savedClock().toISOString(), sessionId: candidate.sessionId,
      visit: { id: 'visit-one', revision: 1, beneficiaryId: 'P01', ancStage: 3, status: 'saved',
        syncStatus: 'queued', verificationStatus: 'not_submitted', bp: candidate.visit.bp,
        monthsPregnant: candidate.visit.monthsPregnant, followUpDate: candidate.visit.followUpDate,
        symptoms: candidate.visit.symptoms, medicinesGiven: candidate.visit.medicinesGiven,
        flags: [{ code: 'BP_REVIEW' }], ruleVersion: 'demo-anc-v1' },
    } });
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(observed).toHaveBeenCalledTimes(1);
    expect(observed.mock.results[0]?.value).toEqual(repository.getSnapshot());
    expect(repository.getSnapshot()).toMatchObject({
      workingDraft: null, outbox: [{ visitId: 'visit-one', revision: 1, attempts: 0, lastError: null }], remoteVisits: [],
    });
    expect(storage.open().get('visit-one')?.visit).toEqual(repository.get('visit-one')?.visit);
  });

  it('rejects invalid and unconfirmed direct candidates before writing or adding claim inputs', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, parsed } = preparedFor();
    const unconfirmed = { ...candidate, visit: parsed.state.visit };
    const invalid = { ...candidate, visit: { ...candidate.visit,
      bp: { ...candidate.visit.bp, value: { systolic: 13, diastolic: 90 } },
    } };
    storage.setItem.mockClear();
    for (const attempt of [null, unconfirmed, invalid, { ...candidate, acknowledgement: null }]) {
      expect(await repository.accept(attempt as FinalizationCandidate)).toEqual({ ok: false, code: 'INVALID_CANDIDATE' });
    }
    expect(selectMonthlyClaims(repository.getSnapshot()!.savedVisits, '2026-11').totals.recorded).toBe(0);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('returns the same durable visit after a duplicate save or reload and rejects a different payload using that ID', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate } = preparedFor();
    expect(repository.saveDraft(preparedFor().working).ok).toBe(true);
    const result = await repository.accept(candidate);
    storage.setItem.mockClear();
    expect(await repository.accept(candidate)).toEqual({ ...result, duplicate: true });
    const reloaded = storage.open();
    const { candidate: repeated } = preparedFor('visit-one', PRIMARY_TRANSCRIPT, 'new-runtime-session');
    expect(await reloaded.accept(repeated)).toMatchObject({ ok: true, duplicate: true,
      receipt: { sessionId: 'new-runtime-session', finalizedAt: savedClock().toISOString() } });
    expect(await reloaded.accept(preparedFor('visit-one', NORMAL_TRANSCRIPT).candidate)).toEqual({ ok: false, code: 'RECORD_CONFLICT' });
    expect(reloaded.getSnapshot()?.outbox).toHaveLength(1);
    expect(selectMonthlyClaims(reloaded.getSnapshot()!.savedVisits, '2026-11').totals.recorded).toBe(1);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('preserves the committed draft and never publishes a successful change after a quota failure', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, working } = preparedFor();
    expect(repository.saveDraft(working)).toEqual({ ok: true });
    const before = repository.getSnapshot();
    const raw = storage.records.get(STORAGE_KEY);
    const listener = vi.fn();
    repository.subscribe(listener);
    storage.setFailWrite(true);
    expect(await repository.accept(candidate)).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(repository.getSnapshot()).toBe(before);
    expect(storage.records.get(STORAGE_KEY)).toBe(raw);
    expect(storage.open().getSnapshot()?.workingDraft).toEqual(working);
    expect(listener).not.toHaveBeenCalled();
    storage.setFailWrite(false);
    expect(await repository.accept(candidate)).toMatchObject({ ok: true, duplicate: false });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('rejects an earlier candidate after the same draft has newer clinical content', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, working } = preparedFor();
    expect(repository.saveDraft(working)).toEqual({ ok: true });
    const newer: PersistedWorkingDraft = {
      ...working,
      visit: {
        ...working.visit,
        notes: 'Reviewed the visit again.',
        bp: {
          ...working.visit.bp, state: 'needs_confirmation', value: { systolic: 120, diastolic: 80 },
          evidence: ['BP 120/80'], version: working.visit.bp.version + 1,
          confirmedAt: null, confirmedVersion: null,
        },
      },
    };
    expect(repository.saveDraft(newer)).toEqual({ ok: true });
    const before = repository.getSnapshot();
    storage.setItem.mockClear();
    expect(await repository.accept(candidate)).toEqual({ ok: false, code: 'DRAFT_CONFLICT' });
    expect(repository.getSnapshot()).toBe(before);
    expect(storage.open().getSnapshot()?.workingDraft).toEqual(newer);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('accepts a later save retry while preserving optional confirmations from the first attempt', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, working, acknowledged } = preparedFor();
    expect(repository.saveDraft(working)).toEqual({ ok: true });
    expect(working.visit.symptoms.state).toBe('needs_confirmation');
    storage.setFailWrite(true);
    expect(await repository.accept(candidate)).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });

    const retryClock = () => new Date('2026-11-27T04:30:30.000Z');
    const retry = prepareRecordFinalization(acknowledgeFinalReview(acknowledged, acknowledgement, retryClock));
    if (!retry.ok) throw new Error('Expected a validated retry');
    expect(retry.candidate.acknowledgement.acknowledgedAt).toBe(retryClock().toISOString());
    expect(retry.candidate.visit.symptoms.confirmedAt).toBe(fixedClock().toISOString());

    storage.setFailWrite(false);
    storage.setItem.mockClear();
    expect(await repository.accept(retry.candidate)).toMatchObject({ ok: true, duplicate: false });
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(repository.getSnapshot()?.savedVisits[0]?.symptoms.confirmedAt).toBe(fixedClock().toISOString());
  });

  it.each([
    ['invalid JSON', '{', 'CORRUPT_SNAPSHOT'],
    ['malformed version-one record', '{"schemaVersion":1}', 'CORRUPT_SNAPSHOT'],
    ['unsupported version', '{"schemaVersion":2}', 'UNSUPPORTED_SCHEMA_VERSION'],
  ])('requires explicit recovery for %s', (_label, raw, code) => {
    const storage = storageHarness();
    storage.records.set(STORAGE_KEY, raw);
    storage.records.set('unrelated', 'preserved');
    const repository = storage.open();
    expect(repository.getSnapshot()).toBeNull();
    expect(repository.getRecoveryError()).toBe(code);
    expect(repository.updatePreferences({ consent: 'granted' })).toEqual({ ok: false, code });
    expect(storage.setItem).not.toHaveBeenCalled();
    storage.setFailWrite(true);
    expect(repository.reset()).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(storage.records.get(STORAGE_KEY)).toBe(raw);
    storage.setFailWrite(false);
    expect(repository.reset()).toEqual({ ok: true });
    expect(repository.getSnapshot()?.beneficiaries).toHaveLength(8);
    expect(repository.getRecoveryError()).toBeNull();
    expect(storage.records.get('unrelated')).toBe('preserved');
  });

  it('reports denied reads and fresh seed write failures without publishing data', () => {
    const storage = storageHarness();
    storage.getItem.mockImplementationOnce(() => { throw new DOMException('Denied', 'SecurityError'); });
    const denied = storage.open();
    expect(denied.getRecoveryError()).toBe('STORAGE_UNAVAILABLE');
    expect(denied.getSnapshot()).toBeNull();
    expect(storage.setItem).not.toHaveBeenCalled();

    storage.setFailWrite(true);
    const failed = storage.open();
    expect(failed.getRecoveryError()).toBe('STORAGE_WRITE_FAILED');
    expect(failed.getSnapshot()).toBeNull();
    expect(storage.records.has(STORAGE_KEY)).toBe(false);
  });

  it('rejects modified or missing review fields, duplicate IDs and inconsistent saved metadata', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    await savePrepared(repository);
    const before = repository.getSnapshot()!;
    const visit = before.savedVisits[0]!;
    const corruptRecords: Visit[][] = [
      [visit, visit],
      [{ ...visit, flags: [] }],
      [{ ...visit, flags: [{ code: 'INVALID_FLAG', reason: 'Wrong flag', evidence: ['BP'] }] }],
      [{ ...visit, ruleVersion: 'unknown-version' }],
      [{ ...visit, verificationStatus: 'pending' }],
      [{ ...visit, bp: { ...visit.bp, state: 'needs_confirmation', confirmedAt: null, confirmedVersion: null } }],
    ];
    storage.setItem.mockClear();
    for (const savedVisits of corruptRecords) {
      const raw = JSON.stringify({ ...before, savedVisits });
      storage.records.set(STORAGE_KEY, raw);
      expect(storage.open().getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
      expect(storage.records.get(STORAGE_KEY)).toBe(raw);
    }
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('stores user-entered draft text and consent without persisting capture infrastructure', () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { working } = preparedFor();
    const valid = { ...working, transcriptInput: 'This is editable demo text.' };
    expect(repository.saveDraft(valid)).toEqual({ ok: true });
    expect(repository.updatePreferences({ consent: 'declined', simulatedOffline: true })).toEqual({ ok: true });
    const audio = { ...valid, audio: { bytes: [12, 129, 31] } };
    expect(repository.saveDraft(audio)).toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
    expect(storage.open().getSnapshot()).toMatchObject({
      workingDraft: valid, savedVisits: [], outbox: [], remoteVisits: [],
      consent: 'declined', settings: { simulatedOffline: true },
    });
    expect(Object.keys(JSON.parse(storage.records.get(STORAGE_KEY)!).workingDraft).sort()).toEqual([
      'inputMode', 'step', 'submittedTranscript', 'transcriptInput', 'updatedAt', 'visit',
    ]);
  });

  it('rejects a candidate for a different active draft and never lets discard remove saved visits', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, working } = preparedFor();
    const other = { ...working, visit: draftFor('visit-two', 'P05') };
    expect(repository.saveDraft(other)).toEqual({ ok: true });
    expect(repository.saveDraft(working)).toEqual({ ok: false, code: 'DRAFT_CONFLICT' });
    expect(await repository.accept(candidate)).toMatchObject({ ok: false, code: 'DRAFT_CONFLICT' });
    expect(repository.getSnapshot()?.workingDraft).toEqual(other);
    expect(repository.discard('visit-two')).toEqual({ ok: true });
    expect(repository.saveDraft(working)).toEqual({ ok: true });
    expect(await repository.accept(candidate)).toMatchObject({ ok: true });
    expect(repository.saveDraft(other)).toEqual({ ok: true });
    expect(repository.discard('visit-one')).toEqual({ ok: true });
    expect(repository.getSnapshot()?.workingDraft).toEqual(other);
    expect(repository.discard('visit-two')).toEqual({ ok: true });
    expect(repository.count()).toBe(1);
    expect(repository.getSnapshot()?.outbox).toHaveLength(1);
  });

  it('freezes saved data at all levels and rejects clinical mutations through the sync transaction', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    const { candidate, working } = preparedFor();
    expect(repository.saveDraft(working).ok).toBe(true);
    await repository.accept(candidate);
    const current = repository.getSnapshot()!;
    expect(Object.isFrozen(current.savedVisits[0]?.bp.value)).toBe(true);
    expect(Object.isFrozen(current.savedVisits[0]?.symptoms.findings?.[0]?.evidence)).toBe(true);
    storage.setItem.mockClear();
    expect(repository.transaction((previous) => ({ ...previous,
      savedVisits: previous.savedVisits.map((visit) => ({ ...visit, notes: 'new clinical note' })),
    }))).toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
    expect(repository.transaction((previous) => ({ ...previous, savedVisits: [], outbox: [] })))
      .toEqual({ ok: false, code: 'INVALID_SNAPSHOT' });
    expect(repository.getSnapshot()).toBe(current);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('requeues interrupted sync on reload via one write and preserves the stored snapshot if that write fails', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    await savePrepared(repository);
    expect(repository.transaction((snapshot) => ({ ...snapshot,
      savedVisits: snapshot.savedVisits.map((visit) => ({ ...visit, syncStatus: 'syncing' })),
      outbox: snapshot.outbox.map((item) => ({ ...item, attempts: 1 })),
    }))).toEqual({ ok: true });
    const before = storage.records.get(STORAGE_KEY);
    storage.setFailWrite(true);
    expect(storage.open().getRecoveryError()).toBe('STORAGE_WRITE_FAILED');
    expect(storage.records.get(STORAGE_KEY)).toBe(before);
    storage.setFailWrite(false);
    storage.setItem.mockClear();
    const recovered = storage.open();
    expect(recovered.getSnapshot()?.savedVisits[0]).toMatchObject({ id: 'visit-one', syncStatus: 'queued' });
    expect(recovered.getSnapshot()?.outbox[0]?.attempts).toBe(1);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('rejects synchronization transactions from before a reset, including a reset whose write failed', async () => {
    const storage = storageHarness();
    const repository = storage.open();
    await savePrepared(repository);
    const generation = repository.getGeneration();
    const lateMutation = vi.fn((snapshot) => snapshot);

    storage.setFailWrite(true);
    expect(repository.reset()).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(repository.count()).toBe(1);
    expect(repository.transaction(lateMutation, generation)).toEqual({ ok: false, code: 'STALE_GENERATION' });
    storage.setFailWrite(false);
    expect(repository.reset()).toEqual({ ok: true });
    expect(repository.transaction(lateMutation, generation)).toEqual({ ok: false, code: 'STALE_GENERATION' });
    expect(lateMutation).not.toHaveBeenCalled();
    expect(repository.getSnapshot()).toMatchObject({ workingDraft: null, savedVisits: [], outbox: [], remoteVisits: [] });
  });
});

async function savePrepared(repository: LocalVisitRepository) {
  const { candidate, working } = preparedFor();
  expect(repository.saveDraft(working).ok).toBe(true);
  expect((await repository.accept(candidate)).ok).toBe(true);
}
