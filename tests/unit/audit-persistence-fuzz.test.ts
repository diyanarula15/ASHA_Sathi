import { describe, expect, it } from 'vitest';
import type { Clock } from '../../src/domain/clock';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  beginParseRequest,
  freezeClone,
  getRecordFingerprint,
  initializeEngine,
  respondToConfirmation,
  tryApplyParseResult,
  type FinalizationCandidate,
} from '../../src/domain/confirmation';
import { selectMonthlyClaims, selectClaimReadiness } from '../../src/domain/claims';
import { selectDailyBriefing } from '../../src/domain/dailyBriefing';
import { isISODate, isUTCInstant } from '../../src/domain/date';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { followUpTaskId, selectFollowUpTasks } from '../../src/domain/followUpPlanner';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import { selectPatientMemory } from '../../src/domain/patientMemory';
import { prepareRecordFinalization } from '../../src/domain/process';
import type {
  Beneficiary,
  CorrectionField,
  FollowUpDraftLink,
  RevisionLink,
  Visit,
  VocabularyEntry,
} from '../../src/domain/types';
import { validateClinicalField } from '../../src/domain/validation';
import type {
  VisitController,
  VisitParserPort,
  VisitSessionContext,
} from '../../src/features/visit-workflow/contracts';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import type {
  LocalVisitRepository,
  PersistedSnapshot,
} from '../../src/services/persistence/contracts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import {
  getVerificationFingerprint,
  isCanonicalPersistedSnapshot,
  sameImmutableVisit,
} from '../../src/services/persistence/schema';
import {
  selectPendingReviewVisits,
  selectRemoteVisits,
} from '../../src/services/persistence/selectors';
import { createInMemoryVisitRepository } from '../../src/services/persistence/sessionRepository';
import { createSyncRunner } from '../../src/services/sync';
import {
  createSimulatedRemoteAdapter,
  RemoteVisitConflict,
  type RemoteVisitAdapter,
  type SyncAcknowledgment,
} from '../../src/services/sync/remoteAdapter';

// ============================================================================
// Isolated Test Harness (No real localStorage / disk mutation)
// ============================================================================

class MockStorage implements Pick<Storage, 'getItem' | 'setItem'> {
  private map = new Map<string, string>();
  public getCount = 0;
  public setCount = 0;
  public getError: Error | null = null;
  public nextSetError: Error | null = null;
  public persistentSetError: Error | null = null;
  public setHook: ((key: string, value: string, callIndex: number) => Error | null) | null = null;

  getItem(key: string): string | null {
    this.getCount += 1;
    if (this.getError) throw this.getError;
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.setCount += 1;
    if (this.nextSetError) {
      const err = this.nextSetError;
      this.nextSetError = null;
      throw err;
    }
    if (this.persistentSetError) {
      throw this.persistentSetError;
    }
    if (this.setHook) {
      const err = this.setHook(key, value, this.setCount);
      if (err) throw err;
    }
    this.map.set(key, value);
  }

  raw(): string | null {
    return this.map.get(STORAGE_KEY) ?? null;
  }

  injectRaw(raw: string): void {
    this.map.set(STORAGE_KEY, raw);
  }

  snapshotParsed(): Record<string, unknown> {
    const raw = this.raw();
    if (!raw) throw new Error('Expected stored snapshot');
    return JSON.parse(raw) as Record<string, unknown>;
  }
}

function makeQuotaError(): Error {
  const err = new Error('QuotaExceededError: Storage limit reached');
  err.name = 'QuotaExceededError';
  return err;
}

class AdvancingClock {
  private ms: number;
  constructor(startIso = '2026-11-27T04:30:00.000Z') {
    this.ms = Date.parse(startIso);
  }
  readonly clock: Clock = () => new Date(this.ms);
  tick(deltaMs = 1000): void {
    this.ms += deltaMs;
  }
  set(iso: string): void {
    this.ms = Date.parse(iso);
  }
}

function makeIdGenerator(prefix = 'id'): () => string {
  let seq = 0;
  return () => `${prefix}-${++seq}`;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VALID_TRANSCRIPTS = [
  'Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.',
  'Chhah mahine, BP 120 by 80, bukhar hai, TT laga diya, 10 din baad follow-up.',
  'Aath mahine, BP 145 by 95, sir dard hai, koi dawa nahi di, kal follow-up.',
  'Paanch mahine, BP 110 by 70, koi lakshan nahi, IFA aur TT de diya, parso follow-up.',
  'Nau mahine, BP 150 by 100, khoon aa raha hai, dhundhla dikh raha hai, 3 din baad follow-up.',
] as const;

const PARTIAL_TRANSCRIPTS = [
  'Saat mahine, BP 130 by 90.',
  'BP 120 by 80, ek hafte baad follow-up.',
  'BP 13 by 90, saat mahine.',
  'Bukhar shayad hai, BP 125 by 85.',
] as const;

function immutableClinicalKey(visit: Visit): string {
  return getRecordFingerprint({
    ...visit,
    syncStatus: 'not_queued',
    syncedAt: null,
    verificationStatus: 'not_submitted',
    verifiedAt: null,
    verifiedRevision: null,
  });
}

async function driveNewVisitToReview(
  ctrl: VisitController,
  beneficiary: Beneficiary,
  clock: AdvancingClock,
  transcript = VALID_TRANSCRIPTS[0],
): Promise<VisitSessionContext> {
  if (ctrl.getSnapshot().phase === 'idle') {
    expect(ctrl.start(beneficiary)).toBe(true);
  }
  const ctx0 = ctrl.getSnapshot().context!;
  if (ctrl.getSnapshot().phase === 'consent_required') {
    expect(ctrl.consent('granted', ctx0)).toBe(true);
  }
  clock.tick();
  await ctrl.submitTranscript(transcript, 'typed', ctx0);
  if (ctrl.getSnapshot().phase === 'extracted') {
    ctrl.continue(ctx0);
  }
  let guard = 0;
  while (ctrl.getSnapshot().phase !== 'review' && guard < 20) {
    guard += 1;
    clock.tick();
    const snap = ctrl.getSnapshot();
    if (snap.phase === 'confirming' && snap.engine?.activePrompt) {
      ctrl.confirm({ ...snap.engine.activePrompt, response: 'हाँ' });
    } else if (snap.phase === 'asking_missing' || snap.phase === 'correcting' || snap.phase === 'manual_field_entry') {
      const origin = snap.engine?.activeParseRequest?.kind === 'targeted'
        ? snap.engine.activeParseRequest.origin
        : null;
      if (origin) {
        const answer = origin.field === 'bp'
          ? '120 by 80'
          : origin.field === 'monthsPregnant'
            ? '7 mahine'
            : 'ek hafte baad';
        await ctrl.submitCorrection(answer, 'typed', origin);
      }
    } else if (snap.phase === 'reviewing_optional') {
      const clar = snap.summary?.optionalClarifications[0];
      if (clar && snap.engine) {
        ctrl.resolveFinding({
          draftId: snap.context!.draftId,
          beneficiaryId: snap.context!.beneficiaryId,
          sessionId: snap.context!.sessionId,
          field: clar.field,
          fieldVersion: snap.engine.visit[clar.field].version,
          concept: clar.concept,
          resolution: 'absent',
          source: 'typed',
          evidence: 'Clarified absent',
        });
      } else {
        ctrl.continue(snap.context!);
      }
    } else {
      break;
    }
  }
  expect(ctrl.getSnapshot().phase).toBe('review');
  clock.tick();
  expect(ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx0)).toBe(true);
  clock.tick();
  return ctx0;
}

function buildDirectFinalizationCandidate(
  beneficiary: Beneficiary,
  clock: AdvancingClock,
  idGen: () => string,
  transcript = VALID_TRANSCRIPTS[0],
): FinalizationCandidate {
  const createdAt = clock.clock().toISOString();
  const draft: Visit = {
    id: idGen(),
    revision: 1,
    beneficiaryId: beneficiary.id,
    visitType: 'ANC',
    ancStage: beneficiary.ancStage,
    visitDate: '2026-11-27',
    createdAt,
    savedAt: null,
    monthsPregnant: { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    bp: { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    followUpDate: { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    symptoms: { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    medicinesGiven: { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    notes: '',
    transcript: '',
    flags: [],
    ruleVersion: '',
    status: 'working',
    syncStatus: 'not_queued',
    verificationStatus: 'not_submitted',
    syncedAt: null,
    verifiedAt: null,
    verifiedRevision: null,
  };
  let engine = initializeEngine(draft, idGen());
  const begun = beginParseRequest(engine);
  const parsed = parseVisit(transcript, { draft: begun.state.visit, source: 'typed', origin: begun.origin });
  const applied = tryApplyParseResult(begun.state, parsed);
  if (applied.outcome !== 'applied') throw new Error('Parse failed in helper');
  engine = applied.state;
  for (const field of REQUIRED_FIELD_ORDER) {
    clock.tick();
    engine = beginConfirmation(engine, field);
    const res = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, clock.clock);
    if (res.outcome !== 'confirmed') throw new Error(`Confirm failed for ${field}`);
    engine = res.state;
  }
  clock.tick();
  engine = acknowledgeFinalReview(engine, { identity: true, record: true, optional: true, notes: true }, clock.clock);
  const final = prepareRecordFinalization(engine);
  if (!final.ok) throw new Error('Finalization prep failed');
  return final.candidate;
}

// ============================================================================
// PART A: Targeted Stress & Fault-Injection Suites (Section 15)
// ============================================================================

describe('Section 15.1: Rapid repeated accept / commitCorrection clicks & duplicate saves', () => {
  it('deduplicates rapid concurrent controller.finalize calls without creating duplicate records or claims', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('rapid');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });

    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx = await driveNewVisitToReview(ctrl, ben, clk);

    await Promise.all([ctrl.finalize(ctx), ctrl.finalize(ctx), ctrl.finalize(ctx)]);

    expect(ctrl.getSnapshot().phase).toBe('finalized');
    const snap = repo.getSnapshot()!;
    expect(snap.savedVisits).toHaveLength(1);
    expect(snap.outbox).toHaveLength(1);
    const claims = selectMonthlyClaims(snap.savedVisits, '2026-11');
    expect(claims.totals.recorded).toBe(1);
    expect(claims.totals.localQueued).toBe(1);

    // Clicking finalize again after finalized is a safe no-op
    await ctrl.finalize(ctx);
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(1);
  });

  it('repository.accept is idempotent for identical candidate pre-sync & post-sync, and rejects conflicting payload', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('dup-accept');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ben = repo.getSnapshot()!.beneficiaries[0]!;

    const cand = buildDirectFinalizationCandidate(ben, clk, idGen);
    expect(repo.saveDraft({
      visit: {
        ...cand.visit,
        flags: [],
        ruleVersion: '',
        symptoms: cand.visit.symptoms.state === 'confirmed'
          ? { ...cand.visit.symptoms, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null }
          : cand.visit.symptoms,
        medicinesGiven: cand.visit.medicinesGiven.state === 'confirmed'
          ? { ...cand.visit.medicinesGiven, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null }
          : cand.visit.medicinesGiven,
      },
      transcriptInput: cand.visit.transcript,
      submittedTranscript: cand.visit.transcript,
      inputMode: 'typed',
      step: 'review',
      updatedAt: clk.clock().toISOString(),
    }).ok).toBe(true);

    clk.tick();
    const r1 = await repo.accept(cand);
    expect(r1.ok).toBe(true);
    if (!r1.ok) throw new Error('Expected accept ok');
    expect(r1.duplicate).toBe(false);

    // Repeat accept before sync
    const r2 = await repo.accept(cand);
    expect(r2.ok).toBe(true);
    if (!r2.ok) throw new Error('Expected duplicate accept ok');
    expect(r2.duplicate).toBe(true);
    expect(r2.receipt.visit.savedAt).toBe(r1.receipt.visit.savedAt);

    // Sync, then repeat accept again
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });
    clk.tick();
    await runner.run();
    const r3 = await repo.accept(cand);
    expect(r3.ok).toBe(true);
    if (!r3.ok) throw new Error('Expected post-sync duplicate accept ok');
    expect(r3.duplicate).toBe(true);
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(1);
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(1);

    // Conflicting validly-acknowledged payload with same visit ID returns RECORD_CONFLICT
    const mutatedVisit: Visit = { ...cand.visit, notes: `${cand.visit.notes} tampered` };
    const mutatedAck = acknowledgeFinalReview({
      visit: mutatedVisit,
      identity: cand.identity,
      sessionId: cand.sessionId,
      promptSequence: 1,
      activePrompt: null,
      confirmationReceipts: cand.confirmationReceipts,
      acknowledgement: null,
      requestSequence: 1,
      activeParseRequest: null,
    }, { identity: true, record: true, optional: true, notes: true }, clk.clock);
    const mutatedFinal = prepareRecordFinalization(mutatedAck);
    expect(mutatedFinal.ok).toBe(true);
    if (!mutatedFinal.ok) throw new Error('Expected mutatedFinal ok');
    const rConflict = await repo.accept(mutatedFinal.candidate);
    expect(rConflict).toEqual({ ok: false, code: 'RECORD_CONFLICT' });
  });

  it('deduplicates rapid repeated commitCorrection calls and rejects conflicting / post-sync replays', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corr-dup');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });

    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    expect(ctrl.closeReceipt()).toBe(true);
    clk.tick();
    await runner.run();

    const v1 = repo.getSnapshot()!.remoteVisits[0]!;
    const reqRes = repo.requestCorrection({
      visitId: v1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(v1),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-1',
      fields: ['bp'],
      reason: 'Re-check BP',
    });
    expect(reqRes.ok).toBe(true);
    if (!reqRes.ok) throw new Error('Expected requestCorrection ok');

    expect(ctrl.startCorrection(v1, reqRes.request)).toBe(true);
    const ctx2 = ctrl.getSnapshot().context!;
    expect(ctrl.editCandidate('bp', {
      value: { systolic: 118, diastolic: 78 },
      state: 'needs_confirmation',
      source: 'typed',
      evidence: ['118/78'],
      version: 0,
      confirmedVersion: null,
      confirmedAt: null,
    }, ctx2)).toBe(true);
    clk.tick();
    expect(ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    expect(ctrl.continue(ctx2)).toBe(true);
    clk.tick();
    expect(ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx2)).toBe(true);

    const finalPrep = prepareRecordFinalization(ctrl.getSnapshot().engine!);
    expect(finalPrep.ok).toBe(true);
    if (!finalPrep.ok) throw new Error('Expected final prep ok');

    const resolutions = [ctrl.getSnapshot().correctionMeta!.resolutions.bp!];
    const gen = repo.getGeneration();

    // Concurrent finalization clicks via controller
    clk.tick();
    await Promise.all([ctrl.finalize(ctx2), ctrl.finalize(ctx2), ctrl.finalize(ctx2)]);
    expect(ctrl.getSnapshot().phase).toBe('finalized');

    const afterCommit = repo.getSnapshot()!;
    expect(afterCommit.savedVisits).toHaveLength(1);
    expect(afterCommit.savedVisits[0]!.revision).toBe(2);
    expect(afterCommit.revisionHistory).toHaveLength(1);
    expect(afterCommit.revisionHistory![0]!.revision).toBe(1);
    expect(afterCommit.revisionLinks).toHaveLength(1);

    // Direct duplicate commitCorrection with exact same candidate returns duplicate: true
    const dupRes = await repo.commitCorrection({
      requestId: 'req-1',
      targetRevision: 1,
      expectedGeneration: gen,
      candidate: finalPrep.candidate,
      resolutions,
    });
    expect(dupRes.ok).toBe(true);
    if (!dupRes.ok) throw new Error('Expected duplicate commitCorrection ok');
    expect(dupRes.duplicate).toBe(true);
    expect(repo.getSnapshot()!.revisionHistory).toHaveLength(1);

    // Direct commitCorrection with modified (validly acknowledged) payload returns RECORD_CONFLICT
    const mutatedVisit: Visit = { ...finalPrep.candidate.visit, notes: 'mutated' };
    const mutatedAck = acknowledgeFinalReview({
      visit: mutatedVisit,
      identity: finalPrep.candidate.identity,
      sessionId: finalPrep.candidate.sessionId,
      promptSequence: 1,
      activePrompt: null,
      confirmationReceipts: finalPrep.candidate.confirmationReceipts,
      acknowledgement: null,
      requestSequence: 1,
      activeParseRequest: null,
    }, { identity: true, record: true, optional: true, notes: true }, clk.clock);
    const mutatedFinal = prepareRecordFinalization(mutatedAck);
    expect(mutatedFinal.ok).toBe(true);
    if (!mutatedFinal.ok) throw new Error('Expected mutatedFinal ok');
    const conflictRes = await repo.commitCorrection({
      requestId: 'req-1',
      targetRevision: 1,
      expectedGeneration: gen,
      candidate: mutatedFinal.candidate,
      resolutions,
    });
    expect(conflictRes).toEqual({ ok: false, code: 'RECORD_CONFLICT' });

    // After sync (status becomes resolved_after_sync), replaying commitCorrection must fail with RECORD_CONFLICT
    clk.tick();
    await runner.run();
    const postSyncReplay = await repo.commitCorrection({
      requestId: 'req-1',
      targetRevision: 1,
      expectedGeneration: gen,
      candidate: finalPrep.candidate,
      resolutions,
    });
    expect(postSyncReplay).toEqual({ ok: false, code: 'RECORD_CONFLICT' });
  });

  it('commitCorrection rejects confirmed_unchanged if notes actually changed or kept_unknown on required field', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corr-res-guard');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });

    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    expect(ctrl.closeReceipt()).toBe(true);
    clk.tick();
    await runner.run();

    const v1 = repo.getSnapshot()!.remoteVisits[0]!;
    const reqRes = repo.requestCorrection({
      visitId: v1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(v1),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-notes-guard',
      fields: ['bp', 'notes'],
      reason: 'Check BP and notes',
    });
    if (!reqRes.ok) throw new Error('Expected requestCorrection ok');

    expect(ctrl.startCorrection(v1, reqRes.request)).toBe(true);
    const ctx2 = ctrl.getSnapshot().context!;
    expect(ctrl.confirmCorrectionUnchanged('bp', 'BP confirmed same', ctx2)).toBe(true);
    expect(ctrl.continue(ctx2)).toBe(true); // confirms bp or moves to reviewing_optional
    if (ctrl.getSnapshot().phase === 'confirming') {
      ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    expect(ctrl.editNotes('New modified clinical note', ctx2)).toBe(true);
    expect(ctrl.continue(ctx2)).toBe(true);
    clk.tick();
    expect(ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx2)).toBe(true);
    const prep = prepareRecordFinalization(ctrl.getSnapshot().engine!);
    if (!prep.ok) throw new Error('Expected prep ok');

    // Audit check: direct commitCorrection claiming 'confirmed_unchanged' on modified notes
    // OR 'kept_unknown' on unchanged required field 'bp' MUST be rejected
    const badRes = await repo.commitCorrection({
      requestId: 'req-notes-guard',
      targetRevision: 1,
      expectedGeneration: repo.getGeneration(),
      candidate: prep.candidate,
      resolutions: [
        { field: 'bp', kind: 'kept_unknown', explanation: 'forged kept_unknown on bp', resolvedAt: clk.clock().toISOString() },
        { field: 'notes', kind: 'confirmed_unchanged', explanation: 'forged unchanged on modified notes', resolvedAt: clk.clock().toISOString() },
      ],
    });
    expect(badRes.ok).toBe(false);
  });
});

describe('Section 15.2: Duplicate / concurrent sync runs (runner.run() re-entrancy)', () => {
  it('coalesces concurrent runner.run() calls on same runner and across two runners on same repository', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('sync-re');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });

    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx);
    expect(ctrl.closeReceipt()).toBe(true);

    const gate = deferred<SyncAcknowledgment>();
    let upsertCalls = 0;
    const remote: RemoteVisitAdapter = {
      async upsert(visit, signal) {
        upsertCalls += 1;
        signal?.throwIfAborted();
        const ack = await gate.promise;
        return { visitId: visit.id, revision: ack.revision };
      },
    };

    const runnerA = createSyncRunner({ repository: repo, remote, clock: clk.clock });
    const runnerB = createSyncRunner({ repository: repo, remote, clock: clk.clock });

    const p1 = runnerA.run();
    const p2 = runnerA.run();
    const p3 = runnerB.run();

    expect(p1).toBe(p2);
    expect(p1).toBe(p3);

    // Allow drain microtask to reach remote.upsert
    await Promise.resolve();
    await Promise.resolve();
    expect(upsertCalls).toBe(1);
    expect(runnerA.getState().running).toBe(true);

    clk.tick();
    gate.resolve({ visitId: repo.getSnapshot()!.savedVisits[0]!.id, revision: 1 });
    await Promise.all([p1, p2, p3]);

    expect(upsertCalls).toBe(1);
    expect(runnerA.getState()).toEqual({ running: false, error: null });
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(1);
    expect(repo.getSnapshot()!.outbox).toHaveLength(0);
  });

  it('drains newly finalized outbox item appended mid-sync and aborts cleanly on offline toggle', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('sync-mid');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });

    const ben0 = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx0 = await driveNewVisitToReview(ctrl, ben0, clk);
    await ctrl.finalize(ctx0);
    expect(ctrl.closeReceipt()).toBe(true);

    const upserted: string[] = [];
    const firstGate = deferred<void>();
    const simRemote = createSimulatedRemoteAdapter(repo);
    const remote: RemoteVisitAdapter = {
      async upsert(visit, signal) {
        upserted.push(visit.id);
        if (upserted.length === 1) await firstGate.promise;
        return simRemote.upsert(visit, signal);
      },
    };

    const runner = createSyncRunner({ repository: repo, remote, clock: clk.clock });
    const runPromise = runner.run();
    await Promise.resolve();
    await Promise.resolve();
    expect(upserted).toHaveLength(1);

    // Queue a second visit while first is in flight
    const ben1 = repo.getSnapshot()!.beneficiaries[1]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben1, clk);
    await ctrl.finalize(ctx1);
    expect(ctrl.closeReceipt()).toBe(true);

    clk.tick();
    firstGate.resolve();
    await runPromise;

    expect(upserted).toHaveLength(2);
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(2);
    expect(repo.getSnapshot()!.outbox).toHaveLength(0);

    // Now test offline cancellation mid-flight
    const ben2 = repo.getSnapshot()!.beneficiaries[2]!;
    const ctx2 = await driveNewVisitToReview(ctrl, ben2, clk);
    await ctrl.finalize(ctx2);
    expect(ctrl.closeReceipt()).toBe(true);

    const hangGate = deferred<SyncAcknowledgment>();
    let aborted = false;
    const cancelRemote: RemoteVisitAdapter = {
      upsert(_visit, signal) {
        signal?.addEventListener('abort', () => { aborted = true; });
        return hangGate.promise;
      },
    };
    const cancelRunner = createSyncRunner({ repository: repo, remote: cancelRemote, clock: clk.clock });
    const pCancel = cancelRunner.run();
    await Promise.resolve();
    await Promise.resolve();
    expect(repo.getSnapshot()!.savedVisits.find((v) => v.beneficiaryId === ben2.id)!.syncStatus).toBe('syncing');

    expect(repo.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    await pCancel;
    expect(aborted).toBe(true);
    expect(cancelRunner.getState().running).toBe(false);
    const v2 = repo.getSnapshot()!.savedVisits.find((v) => v.beneficiaryId === ben2.id)!;
    expect(v2.syncStatus).toBe('queued');
    expect(repo.getSnapshot()!.remoteVisits.some((r) => r.id === v2.id)).toBe(false);
  });

  it('repairs interrupted syncing status back to queued upon repository reload', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('sync-reload');
    const repo1 = createLocalVisitRepository({ storage, clock: clk.clock });
    const ben = repo1.getSnapshot()!.beneficiaries[0]!;
    const cand = buildDirectFinalizationCandidate(ben, clk, idGen);

    expect(repo1.saveDraft({
      visit: {
        ...cand.visit,
        flags: [],
        ruleVersion: '',
        symptoms: cand.visit.symptoms.state === 'confirmed'
          ? { ...cand.visit.symptoms, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null }
          : cand.visit.symptoms,
        medicinesGiven: cand.visit.medicinesGiven.state === 'confirmed'
          ? { ...cand.visit.medicinesGiven, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null }
          : cand.visit.medicinesGiven,
      },
      transcriptInput: cand.visit.transcript,
      submittedTranscript: cand.visit.transcript,
      inputMode: 'typed',
      step: 'review',
      updatedAt: clk.clock().toISOString(),
    }).ok).toBe(true);
    await repo1.accept(cand);

    // Transition to syncing without finishing
    const tx = repo1.transaction((snap) => ({
      ...snap,
      savedVisits: snap.savedVisits.map((v) => ({ ...v, syncStatus: 'syncing' as const })),
      outbox: snap.outbox.map((o) => ({ ...o, attempts: 1 })),
    }));
    expect(tx.ok).toBe(true);

    // Reload repository from storage
    const repo2 = createLocalVisitRepository({ storage, clock: clk.clock });
    expect(repo2.getRecoveryError()).toBeNull();
    expect(repo2.getSnapshot()!.savedVisits[0]!.syncStatus).toBe('queued');
  });
});

describe('Section 15.3: QuotaExceededError / storage write failures across all operations', () => {
  it('handles QuotaExceededError during initial seed, initial draft save, consent, accept, and recovers on retry', async () => {
    // 1. Seed failure on empty storage
    const emptyStorage = new MockStorage();
    const clk = new AdvancingClock();
    emptyStorage.nextSetError = makeQuotaError();
    const failedSeedRepo = createLocalVisitRepository({ storage: emptyStorage, clock: clk.clock });
    expect(failedSeedRepo.getSnapshot()).toBeNull();
    expect(failedSeedRepo.getRecoveryError()).toBe('STORAGE_WRITE_FAILED');

    // 2. Initial draft save QuotaExceededError
    const storage = new MockStorage();
    const idGen = makeIdGenerator('quota-init');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const ben = repo.getSnapshot()!.beneficiaries[0]!;

    storage.nextSetError = makeQuotaError();
    expect(ctrl.start(ben)).toBe(true);
    expect(ctrl.getSnapshot().persistenceError).toBe('DRAFT_WRITE_FAILED');
    expect(repo.getSnapshot()!.workingDraft).toBeNull();

    // Retry draft save succeeds once quota clears
    expect(ctrl.retryPersistence()).toBe(true);
    expect(ctrl.getSnapshot().persistenceError).toBeNull();
    expect(repo.getSnapshot()!.workingDraft?.visit.beneficiaryId).toBe(ben.id);

    // 3. Consent QuotaExceededError (granted stays blocked, declined permits manual workflow)
    const ctx = ctrl.getSnapshot().context!;
    storage.nextSetError = makeQuotaError();
    expect(ctrl.consent('granted', ctx)).toBe(false);
    expect(ctrl.getSnapshot().phase).toBe('consent_required');
    expect(ctrl.getSnapshot().persistenceError).toBe('CONSENT_WRITE_FAILED');
    expect(repo.getSnapshot()!.consent).toBe('unknown');

    expect(ctrl.retryPersistence()).toBe(true);
    expect(ctrl.getSnapshot().persistenceError).toBeNull();
    expect(ctrl.getSnapshot().phase).toBe('ready');
    expect(repo.getSnapshot()!.consent).toBe('granted');

    // 4. Finalize / accept QuotaExceededError
    await driveNewVisitToReview(ctrl, ben, clk);
    storage.nextSetError = makeQuotaError();
    await ctrl.finalize(ctx);
    expect(ctrl.getSnapshot().phase).toBe('review');
    expect(ctrl.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(0);
    expect(repo.getSnapshot()!.outbox).toHaveLength(0);

    // Retry finalize succeeds once storage recovers
    clk.tick();
    await ctrl.finalize(ctx);
    expect(ctrl.getSnapshot().phase).toBe('finalized');
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(1);
    expect(repo.getSnapshot()!.outbox).toHaveLength(1);
  });

  it('handles QuotaExceededError during commitCorrection, sync, follow-up completion, and updateVocabulary', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('quota-ops');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });

    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    expect(ctrl.closeReceipt()).toBe(true);

    // A. QuotaExceededError during sync transition to 'syncing'
    storage.nextSetError = makeQuotaError();
    await runner.run();
    expect(runner.getState().error).toBe('STORAGE_WRITE_FAILED');
    expect(repo.getSnapshot()!.savedVisits[0]!.syncStatus).toBe('queued');
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);

    // B. QuotaExceededError on transition to 'synced' AFTER remote.upsert resolved
    // Fail on the 2nd setItem call (1st = syncing, 2nd = synced, 3rd = failed status write)
    let syncWrites = 0;
    storage.setHook = () => {
      syncWrites += 1;
      if (syncWrites >= 2) return makeQuotaError();
      return null;
    };
    await runner.run();
    storage.setHook = null;
    expect(runner.getState().error).toBe('STORAGE_WRITE_FAILED');
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);
    expect(repo.getSnapshot()!.savedVisits[0]!.syncStatus).toBe('syncing');

    // Reloading repairs syncing -> queued and next sync succeeds
    const reloaded = createLocalVisitRepository({ storage, clock: clk.clock });
    expect(reloaded.getSnapshot()!.savedVisits[0]!.syncStatus).toBe('queued');
    const runner2 = createSyncRunner({ repository: reloaded, clock: clk.clock });
    clk.tick();
    await runner2.run();
    expect(reloaded.getSnapshot()!.remoteVisits).toHaveLength(1);

    // C. QuotaExceededError during deliverCorrectionRequests in sync
    const v1 = reloaded.getSnapshot()!.remoteVisits[0]!;
    expect(reloaded.updatePreferences({ simulatedOffline: true }).ok).toBe(true);
    const reqRes = reloaded.requestCorrection({
      visitId: v1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(v1),
      expectedGeneration: reloaded.getGeneration(),
      requestId: 'req-quota',
      fields: ['bp'],
      reason: 'Check BP',
    });
    if (!reqRes.ok) throw new Error('Expected requestCorrection ok');
    expect(reqRes.request.deliveredToLocal).toBe(false);
    expect(reloaded.updatePreferences({ simulatedOffline: false }).ok).toBe(true);

    storage.nextSetError = makeQuotaError();
    await runner2.run();
    expect(runner2.getState().error).toBe('STORAGE_WRITE_FAILED');
    expect(reloaded.getSnapshot()!.correctionRequests![0]!.deliveredToLocal).toBe(false);

    // Now deliver cleanly
    clk.tick();
    await runner2.run();
    expect(reloaded.getSnapshot()!.correctionRequests![0]!.deliveredToLocal).toBe(true);

    // D. QuotaExceededError during commitCorrection
    const ctrl2 = createVisitController({ persistence: reloaded, clock: clk.clock, createId: idGen });
    expect(ctrl2.startCorrection(v1, reloaded.getSnapshot()!.correctionRequests![0]!, 'granted')).toBe(true);
    const ctxCorr = ctrl2.getSnapshot().context!;
    expect(ctrl2.editCandidate('bp', {
      value: { systolic: 118, diastolic: 76 },
      state: 'needs_confirmation',
      source: 'typed',
      evidence: ['118/76'],
      version: 0,
      confirmedVersion: null,
      confirmedAt: null,
    }, ctxCorr)).toBe(true);
    clk.tick();
    expect(ctrl2.confirm({ ...ctrl2.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    expect(ctrl2.continue(ctxCorr)).toBe(true);
    clk.tick();
    expect(ctrl2.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctxCorr)).toBe(true);

    storage.nextSetError = makeQuotaError();
    await ctrl2.finalize(ctxCorr);
    expect(ctrl2.getSnapshot().phase).toBe('review');
    expect(ctrl2.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(reloaded.getSnapshot()!.savedVisits[0]!.revision).toBe(1);
    expect(reloaded.getSnapshot()!.revisionHistory).toHaveLength(0);
    expect(reloaded.getSnapshot()!.revisionLinks).toHaveLength(0);

    // Retry commitCorrection succeeds
    clk.tick();
    await ctrl2.finalize(ctxCorr);
    expect(ctrl2.getSnapshot().phase).toBe('finalized');
    expect(ctrl2.closeReceipt()).toBe(true);
    expect(reloaded.getSnapshot()!.savedVisits[0]!.revision).toBe(2);
    expect(reloaded.getSnapshot()!.revisionHistory).toHaveLength(1);

    // E. QuotaExceededError during follow-up completion accept
    const vSource = reloaded.getSnapshot()!.savedVisits[0]!;
    const task: FollowUpDraftLink = {
      taskId: followUpTaskId(vSource.id),
      sourceVisitId: vSource.id,
      sourceRevision: vSource.revision,
      dueDate: vSource.followUpDate.value!,
    };
    expect(ctrl2.startFollowUp(ben, task)).toBe(true);
    const ctxFu = ctrl2.getSnapshot().context!;
    await driveNewVisitToReview(ctrl2, ben, clk);

    storage.nextSetError = makeQuotaError();
    await ctrl2.finalize(ctxFu);
    expect(ctrl2.getSnapshot().phase).toBe('review');
    expect(ctrl2.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(reloaded.getSnapshot()!.followUpCompletions).toHaveLength(0);
    expect(reloaded.getSnapshot()!.savedVisits).toHaveLength(1);

    clk.tick();
    await ctrl2.finalize(ctxFu);
    expect(ctrl2.getSnapshot().phase).toBe('finalized');
    expect(reloaded.getSnapshot()!.followUpCompletions).toHaveLength(1);
    expect(reloaded.getSnapshot()!.savedVisits).toHaveLength(2);

    // F. QuotaExceededError during updateVocabulary
    const entry: VocabularyEntry = {
      id: 'vocab-1',
      alias: 'chakkar',
      normalizedAlias: 'chakkar',
      target: { kind: 'symptom', code: 'blurred_vision' },
      enabled: true,
      createdAt: clk.clock().toISOString(),
      updatedAt: clk.clock().toISOString(),
    };
    storage.nextSetError = makeQuotaError();
    const vocabFail = reloaded.updateVocabulary('asha-1', [entry], 0);
    expect(vocabFail).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(reloaded.getSnapshot()!.vocabulary?.version).toBe(0);
    expect(reloaded.getSnapshot()!.vocabulary?.scopes).toEqual({});

    const vocabOk = reloaded.updateVocabulary('asha-1', [entry], 0);
    expect(vocabOk).toEqual({ ok: true });
    expect(reloaded.getSnapshot()!.vocabulary?.version).toBe(1);
    expect(reloaded.getSnapshot()!.vocabulary?.scopes['asha-1']).toHaveLength(1);
  });

  it('reset() advances generation to fence pre-reset sync handles without mutating state when storage write fails', () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const genBefore = repo.getGeneration();

    storage.nextSetError = makeQuotaError();
    const res = repo.reset();
    expect(res).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(repo.getGeneration()).toBe(genBefore + 1);
    expect(repo.transaction((s) => s, genBefore)).toEqual({ ok: false, code: 'STALE_GENERATION' });
  });

  it('updateVocabulary returns VOCABULARY_INVALID instead of throwing on non-array entries', () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = repo.updateVocabulary('scope-1', null as any);
    expect(res).toEqual({ ok: false, code: 'VOCABULARY_INVALID' });
  });
});

describe('Section 15.4: Malformed JSON, truncated strings, bad types, schemaVersion, missing keys, corrupt links', () => {
  it('rejects malformed persisted JSON and truncated strings with CORRUPT_SNAPSHOT', () => {
    const cases = ['{broken', '', 'null', '[]', '123', '{"schemaVersion":1,"beneficiaries":['];
    for (const raw of cases) {
      const storage = new MockStorage();
      storage.injectRaw(raw);
      const repo = createLocalVisitRepository({ storage });
      expect(repo.getSnapshot()).toBeNull();
      expect(repo.getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
    }
  });

  it('rejects unsupported schemaVersion values (2, 0, -1, "1", null, true) with UNSUPPORTED_SCHEMA_VERSION', () => {
    const base = new MockStorage();
    createLocalVisitRepository({ storage: base });
    const valid = base.snapshotParsed();

    for (const badVersion of [2, 0, -1, '1', null, true]) {
      const storage = new MockStorage();
      storage.injectRaw(JSON.stringify({ ...valid, schemaVersion: badVersion }));
      const repo = createLocalVisitRepository({ storage });
      expect(repo.getSnapshot()).toBeNull();
      expect(repo.getRecoveryError()).toBe('UNSUPPORTED_SCHEMA_VERSION');
    }
  });

  it('rejects missing keys, wrong field types, and truncated date/instant strings', async () => {
    const base = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corrupt-base');
    const repo0 = createLocalVisitRepository({ storage: base, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo0, clock: clk.clock, createId: idGen });
    const ben = repo0.getSnapshot()!.beneficiaries[0]!;
    const ctx = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx);

    const valid = base.snapshotParsed() as Required<PersistedSnapshot>;

    // Missing top-level key
    const missingVocab = { ...valid } as Record<string, unknown>;
    delete missingVocab.vocabulary;
    const sMissingTop = new MockStorage();
    sMissingTop.injectRaw(JSON.stringify(missingVocab));
    expect(createLocalVisitRepository({ storage: sMissingTop }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // Missing nested key on Visit
    const visitMissingKey = { ...valid.savedVisits[0]! } as Record<string, unknown>;
    delete visitMissingKey.ruleVersion;
    const sMissingVisitKey = new MockStorage();
    sMissingVisitKey.injectRaw(JSON.stringify({ ...valid, savedVisits: [visitMissingKey] }));
    expect(createLocalVisitRepository({ storage: sMissingVisitKey }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // Truncated strings inside valid JSON
    const truncatedDate = { ...valid.savedVisits[0]!, visitDate: '2026-11' };
    const sTruncDate = new MockStorage();
    sTruncDate.injectRaw(JSON.stringify({ ...valid, savedVisits: [truncatedDate] }));
    expect(createLocalVisitRepository({ storage: sTruncDate }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    const truncatedInstant = { ...valid.savedVisits[0]!, savedAt: '2026-11-27T04:30' };
    const sTruncInst = new MockStorage();
    sTruncInst.injectRaw(JSON.stringify({ ...valid, savedVisits: [truncatedInstant] }));
    expect(createLocalVisitRepository({ storage: sTruncInst }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // Wrong field types
    const wrongTypes: Record<string, unknown>[] = [
      { ...valid, savedVisits: {} },
      { ...valid, settings: { simulatedOffline: 'false' } },
      { ...valid, outbox: [{ ...valid.outbox[0]!, attempts: -1 }] },
      { ...valid, savedVisits: [{ ...valid.savedVisits[0]!, revision: '1' }] },
      { ...valid, savedVisits: [{ ...valid.savedVisits[0]!, ancStage: 5 }] },
      {
        ...valid,
        savedVisits: [{
          ...valid.savedVisits[0]!,
          bp: { ...valid.savedVisits[0]!.bp, value: { systolic: '130', diastolic: 90 } },
        }],
      },
    ];
    for (const badSnap of wrongTypes) {
      const st = new MockStorage();
      st.injectRaw(JSON.stringify(badSnap));
      const r = createLocalVisitRepository({ storage: st });
      expect(r.getSnapshot()).toBeNull();
      expect(r.getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
    }
  });

  it('rejects dangling requestId, revision link cycles, wrong beneficiary across revisions, and duplicate history', async () => {
    const base = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corrupt-links');
    const repo0 = createLocalVisitRepository({ storage: base, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo0, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo0, clock: clk.clock });

    const ben = repo0.getSnapshot()!.beneficiaries[0]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    const v1 = repo0.getSnapshot()!.remoteVisits[0]!;
    const req = repo0.requestCorrection({
      visitId: v1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(v1),
      expectedGeneration: repo0.getGeneration(),
      requestId: 'req-link',
      fields: ['bp'],
      reason: 'Verify BP',
    });
    if (!req.ok) throw new Error('Expected request ok');
    expect(ctrl.startCorrection(v1, req.request)).toBe(true);
    const ctx2 = ctrl.getSnapshot().context!;
    expect(ctrl.confirmCorrectionUnchanged('bp', 'Confirmed', ctx2)).toBe(true);
    expect(ctrl.continue(ctx2)).toBe(true);
    if (ctrl.getSnapshot().phase === 'confirming') {
      ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    expect(ctrl.continue(ctx2)).toBe(true);
    clk.tick();
    expect(ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx2)).toBe(true);
    clk.tick();
    await ctrl.finalize(ctx2);

    const valid = base.snapshotParsed() as Required<PersistedSnapshot>;

    // 1. Dangling requestId
    const sDangling = new MockStorage();
    sDangling.injectRaw(JSON.stringify({
      ...valid,
      revisionLinks: [{ ...valid.revisionLinks[0]!, correctionRequestId: 'nonexistent-req' }],
    }));
    expect(createLocalVisitRepository({ storage: sDangling }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // 2. Cycle / non-increasing revision link (revision <= previousRevision)
    const sSelfLoop = new MockStorage();
    sSelfLoop.injectRaw(JSON.stringify({
      ...valid,
      revisionLinks: [{ ...valid.revisionLinks[0]!, revision: 1, previousRevision: 1 }],
    }));
    expect(createLocalVisitRepository({ storage: sSelfLoop }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    const sBackwards = new MockStorage();
    sBackwards.injectRaw(JSON.stringify({
      ...valid,
      revisionLinks: [{ ...valid.revisionLinks[0]!, revision: 1, previousRevision: 2 }],
    }));
    expect(createLocalVisitRepository({ storage: sBackwards }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // 3. Wrong beneficiary across revisions
    const otherBen = valid.beneficiaries[1]!;
    const sWrongBen = new MockStorage();
    sWrongBen.injectRaw(JSON.stringify({
      ...valid,
      revisionHistory: [{ ...valid.revisionHistory[0]!, beneficiaryId: otherBen.id, ancStage: otherBen.ancStage }],
    }));
    expect(createLocalVisitRepository({ storage: sWrongBen }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // 4. Duplicate revision in revisionHistory
    const sDupHist = new MockStorage();
    sDupHist.injectRaw(JSON.stringify({
      ...valid,
      revisionHistory: [valid.revisionHistory[0]!, valid.revisionHistory[0]!],
    }));
    expect(createLocalVisitRepository({ storage: sDupHist }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
  });

  it('rejects non-contiguous revision link (toRevision !== fromRevision + 1)', async () => {
    const base = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corrupt-gap-link');
    const repo0 = createLocalVisitRepository({ storage: base, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo0, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo0, clock: clk.clock });
    const ben = repo0.getSnapshot()!.beneficiaries[0]!;

    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    // Perform r1 -> r2 -> sync -> r2 -> r3
    for (const [rev, reqId, sys] of [[1, 'req-1', 124], [2, 'req-2', 120]] as const) {
      const rem = repo0.getSnapshot()!.remoteVisits[0]!;
      const req = repo0.requestCorrection({
        visitId: rem.id,
        expectedRevision: rev,
        expectedFingerprint: getVerificationFingerprint(rem),
        expectedGeneration: repo0.getGeneration(),
        requestId: reqId,
        fields: ['bp'],
        reason: `Check ${rev}`,
      });
      if (!req.ok) throw new Error('Expected request ok');
      expect(ctrl.startCorrection(rem, req.request)).toBe(true);
      const ctxC = ctrl.getSnapshot().context!;
      ctrl.editCandidate('bp', {
        value: { systolic: sys, diastolic: 80 },
        state: 'needs_confirmation',
        source: 'typed',
        evidence: [`${sys}/80`],
        version: 0,
        confirmedVersion: null,
        confirmedAt: null,
      }, ctxC);
      clk.tick();
      ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
      ctrl.continue(ctxC);
      clk.tick();
      ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctxC);
      clk.tick();
      await ctrl.finalize(ctxC);
      ctrl.closeReceipt();
      clk.tick();
      await runner.run();
    }

    const valid = base.snapshotParsed() as Required<PersistedSnapshot>;
    // Corrupt second link so it jumps 1 -> 3 instead of 2 -> 3
    const badLinks: RevisionLink[] = [
      valid.revisionLinks[0]!,
      { ...valid.revisionLinks[1]!, previousRevision: 1, revision: 3 },
    ];
    const st = new MockStorage();
    st.injectRaw(JSON.stringify({ ...valid, revisionLinks: badLinks }));
    const r = createLocalVisitRepository({ storage: st });
    expect(r.getSnapshot()).toBeNull();
    expect(r.getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
  });

  it('rejects cross-visit correctionRequestId on RevisionLink and duplicate RevisionLinks', async () => {
    const base = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corrupt-cross-link');
    const repo0 = createLocalVisitRepository({ storage: base, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo0, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo0, clock: clk.clock });

    const ben0 = repo0.getSnapshot()!.beneficiaries[0]!;
    const ben1 = repo0.getSnapshot()!.beneficiaries[1]!;

    const ctxA = await driveNewVisitToReview(ctrl, ben0, clk);
    await ctrl.finalize(ctxA);
    ctrl.closeReceipt();
    const ctxB = await driveNewVisitToReview(ctrl, ben1, clk);
    await ctrl.finalize(ctxB);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    for (const [benIdx, reqId] of [[0, 'req-A'], [1, 'req-B']] as const) {
      const rem = repo0.getSnapshot()!.remoteVisits[benIdx]!;
      const req = repo0.requestCorrection({
        visitId: rem.id,
        expectedRevision: 1,
        expectedFingerprint: getVerificationFingerprint(rem),
        expectedGeneration: repo0.getGeneration(),
        requestId: reqId,
        fields: ['bp'],
        reason: 'Verify BP',
      });
      if (!req.ok) throw new Error('Expected request ok');
      expect(ctrl.startCorrection(rem, req.request)).toBe(true);
      const ctxC = ctrl.getSnapshot().context!;
      ctrl.confirmCorrectionUnchanged('bp', 'Confirmed', ctxC);
      ctrl.continue(ctxC);
      if (ctrl.getSnapshot().phase === 'confirming') {
        ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
      }
      ctrl.continue(ctxC);
      clk.tick();
      ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctxC);
      clk.tick();
      await ctrl.finalize(ctxC);
      ctrl.closeReceipt();
    }

    const valid = base.snapshotParsed() as Required<PersistedSnapshot>;
    // Swap correctionRequestIds across visits
    const swappedLinks: RevisionLink[] = [
      { ...valid.revisionLinks[0]!, correctionRequestId: valid.revisionLinks[1]!.correctionRequestId },
      { ...valid.revisionLinks[1]!, correctionRequestId: valid.revisionLinks[0]!.correctionRequestId },
    ];
    const sSwapped = new MockStorage();
    sSwapped.injectRaw(JSON.stringify({ ...valid, revisionLinks: swappedLinks }));
    expect(createLocalVisitRepository({ storage: sSwapped }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // Duplicate RevisionLink for same revision
    const sDupLink = new MockStorage();
    sDupLink.injectRaw(JSON.stringify({
      ...valid,
      revisionLinks: [valid.revisionLinks[0]!, valid.revisionLinks[0]!, valid.revisionLinks[1]!],
    }));
    expect(createLocalVisitRepository({ storage: sDupLink }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
  });

  it('rejects open CorrectionRequest on an already-verified visit and impossible FollowUpCompletion revision', async () => {
    const base = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('corrupt-verified-req');
    const repo0 = createLocalVisitRepository({ storage: base, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo0, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo0, clock: clk.clock });

    const ben = repo0.getSnapshot()!.beneficiaries[0]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    const rem = repo0.getSnapshot()!.remoteVisits[0]!;
    clk.tick();
    const ver = repo0.verifyVisit({
      visitId: rem.id,
      revision: 1,
      expectedGeneration: repo0.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(rem),
    });
    expect(ver.ok).toBe(true);

    // Second visit for same beneficiary to test impossible followUpCompletion revision
    const ctx2 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx2);
    ctrl.closeReceipt();

    const valid = base.snapshotParsed() as Required<PersistedSnapshot>;
    const verifiedVisit = valid.savedVisits[0]!;

    // 1. Open correction request on an already verified visit must fail closed
    const sVerifiedWithOpenReq = new MockStorage();
    sVerifiedWithOpenReq.injectRaw(JSON.stringify({
      ...valid,
      correctionRequests: [{
        id: 'forged-req',
        visitId: verifiedVisit.id,
        targetRevision: 1,
        targetFingerprint: getVerificationFingerprint(verifiedVisit),
        fields: ['bp'],
        reason: 'Forged open request on verified visit',
        createdAt: verifiedVisit.syncedAt!,
        deliveredToLocal: true,
        deliveredAt: verifiedVisit.syncedAt!,
        status: 'requested',
        replacementRevision: null,
      }],
    }));
    expect(createLocalVisitRepository({ storage: sVerifiedWithOpenReq }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');

    // 2. FollowUpCompletion referencing future/nonexistent sourceRevisionAtCompletion (e.g. 99 when src.revision === 1)
    const sBadFuRev = new MockStorage();
    sBadFuRev.injectRaw(JSON.stringify({
      ...valid,
      followUpCompletions: [{
        taskId: followUpTaskId(verifiedVisit.id),
        sourceVisitId: verifiedVisit.id,
        sourceRevisionAtCompletion: 99,
        dueDateAtCompletion: verifiedVisit.followUpDate.value!,
        completedByVisitId: valid.savedVisits[1]!.id,
        completedAt: valid.savedVisits[1]!.savedAt!,
      }],
    }));
    expect(createLocalVisitRepository({ storage: sBadFuRev }).getRecoveryError()).toBe('CORRUPT_SNAPSHOT');
  });
});

describe('Section 15.5: Conflicting local/remote sync & out-of-order/stale verification', () => {
  it('detects remote conflicts, invalid acknowledgments, and blocks verify on superseded or open-correction visits', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('conflict-verify');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const ben = repo.getSnapshot()!.beneficiaries[0]!;

    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();

    const v1Local = repo.getSnapshot()!.savedVisits[0]!;
    const v1Fp = getVerificationFingerprint(v1Local);

    // Verify before sync must fail
    expect(repo.verifyVisit({
      visitId: v1Local.id,
      revision: 1,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: v1Fp,
    })).toEqual({ ok: false, code: 'VISIT_NOT_SYNCED' });

    // Custom remote adapter returning wrong revision acknowledgment
    const badAckRunner = createSyncRunner({
      repository: repo,
      clock: clk.clock,
      remote: {
        async upsert(visit) {
          return { visitId: visit.id, revision: 99 };
        },
      },
    });
    clk.tick();
    await badAckRunner.run();
    expect(badAckRunner.getState().error).toBe('INVALID_ACKNOWLEDGMENT');
    expect(repo.getSnapshot()!.savedVisits[0]!.syncStatus).toBe('failed');
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);

    // Remote conflict error via RemoteVisitConflict
    const conflictRunner = createSyncRunner({
      repository: repo,
      clock: clk.clock,
      remote: {
        async upsert() {
          throw new RemoteVisitConflict('Simulated conflict');
        },
      },
    });
    clk.tick();
    await conflictRunner.run();
    expect(conflictRunner.getState().error).toBe('REMOTE_CONFLICT');
    expect(repo.getSnapshot()!.outbox[0]!.attempts).toBe(2);

    // Real sync succeeds
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });
    clk.tick();
    await runner.run();
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(1);

    // Request correction -> blocks verifyVisit with CORRECTION_OPEN
    const v1Remote = repo.getSnapshot()!.remoteVisits[0]!;
    const reqRes = repo.requestCorrection({
      visitId: v1Remote.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(v1Remote),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-open',
      fields: ['bp'],
      reason: 'Check BP',
    });
    expect(reqRes.ok).toBe(true);
    if (!reqRes.ok) throw new Error('Expected requestCorrection ok');

    expect(repo.verifyVisit({
      visitId: v1Remote.id,
      revision: 1,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(v1Remote),
    })).toEqual({ ok: false, code: 'CORRECTION_OPEN' });

    // Commit r2 locally (unsynced): verify on r1 OR r2 must fail
    expect(ctrl.startCorrection(v1Remote, reqRes.request)).toBe(true);
    const ctx2 = ctrl.getSnapshot().context!;
    ctrl.editCandidate('bp', {
      value: { systolic: 118, diastolic: 78 },
      state: 'needs_confirmation',
      source: 'typed',
      evidence: ['118/78'],
      version: 0,
      confirmedVersion: null,
      confirmedAt: null,
    }, ctx2);
    clk.tick();
    ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    ctrl.continue(ctx2);
    clk.tick();
    ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx2);
    clk.tick();
    await ctrl.finalize(ctx2);
    ctrl.closeReceipt();

    expect(repo.verifyVisit({
      visitId: v1Remote.id,
      revision: 1,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(v1Remote),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    expect(repo.verifyVisit({
      visitId: v1Remote.id,
      revision: 2,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(repo.getSnapshot()!.savedVisits[0]!),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    // Sync r2
    clk.tick();
    await runner.run();
    const v2Remote = repo.getSnapshot()!.remoteVisits[0]!;
    expect(v2Remote.revision).toBe(2);

    // Out-of-order / stale verification for r1 after r2 synced MUST fail
    expect(repo.verifyVisit({
      visitId: v1Remote.id,
      revision: 1,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(v1Remote),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    // Verify r2 with stale fingerprint fails
    expect(repo.verifyVisit({
      visitId: v2Remote.id,
      revision: 2,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(v1Remote),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    // Verify r2 with valid fingerprint succeeds and is idempotent
    clk.tick();
    const okVerify = repo.verifyVisit({
      visitId: v2Remote.id,
      revision: 2,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(v2Remote),
    });
    expect(okVerify.ok).toBe(true);
    if (!okVerify.ok) throw new Error('Expected verify ok');
    expect(okVerify.duplicate).toBe(false);

    clk.tick();
    const dupVerify = repo.verifyVisit({
      visitId: v2Remote.id,
      revision: 2,
      expectedGeneration: repo.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(v2Remote),
    });
    expect(dupVerify.ok).toBe(true);
    if (!dupVerify.ok) throw new Error('Expected dup verify ok');
    expect(dupVerify.duplicate).toBe(true);
    expect(dupVerify.visit.verifiedAt).toBe(okVerify.visit.verifiedAt);

    // Requesting correction on verified r2 fails with VISIT_ALREADY_VERIFIED
    expect(repo.requestCorrection({
      visitId: v2Remote.id,
      expectedRevision: 2,
      expectedFingerprint: getVerificationFingerprint(v2Remote),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-after-verify',
      fields: ['bp'],
      reason: 'Too late',
    })).toEqual({ ok: false, code: 'VISIT_ALREADY_VERIFIED' });
  });

  it('rejects transaction() attempting to tamper with remoteVisits clinical payload while r2 is queued', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('tx-remote-tamper');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });

    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    const v1 = repo.getSnapshot()!.remoteVisits[0]!;
    const req = repo.requestCorrection({
      visitId: v1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(v1),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-tx',
      fields: ['bp'],
      reason: 'Check',
    });
    if (!req.ok) throw new Error('Expected req ok');
    expect(ctrl.startCorrection(v1, req.request)).toBe(true);
    const ctx2 = ctrl.getSnapshot().context!;
    ctrl.editCandidate('bp', {
      value: { systolic: 118, diastolic: 78 },
      state: 'needs_confirmation',
      source: 'typed',
      evidence: ['118/78'],
      version: 0,
      confirmedVersion: null,
      confirmedAt: null,
    }, ctx2);
    clk.tick();
    ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    ctrl.continue(ctx2);
    clk.tick();
    ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx2);
    clk.tick();
    await ctrl.finalize(ctx2);

    const tamperTx = repo.transaction((snap) => ({
      ...snap,
      remoteVisits: snap.remoteVisits.map((r) => ({
        ...r,
        notes: 'TAMPERED_REMOTE_NOTE',
      })),
    }));
    expect(tamperTx.ok).toBe(false);
  });
});

describe('Section 15.6: Simulated multi-tab conflict (STORAGE_CHANGED)', () => {
  it('fails closed with STORAGE_CHANGED across two repository instances sharing backing Storage', async () => {
    const sharedStorage = new MockStorage();
    const clk = new AdvancingClock();
    const idGenA = makeIdGenerator('tabA');
    const idGenB = makeIdGenerator('tabB');

    const repoA = createLocalVisitRepository({ storage: sharedStorage, clock: clk.clock });
    const repoB = createLocalVisitRepository({ storage: sharedStorage, clock: clk.clock });

    const ben0 = repoA.getSnapshot()!.beneficiaries[0]!;
    const ctrlA = createVisitController({ persistence: repoA, clock: clk.clock, createId: idGenA });
    const ctxA = await driveNewVisitToReview(ctrlA, ben0, clk);
    await ctrlA.finalize(ctxA);
    ctrlA.closeReceipt();
    const runnerA = createSyncRunner({ repository: repoA, clock: clk.clock });
    clk.tick();
    await runnerA.run();
    const tabARawAfterSync = sharedStorage.raw();

    // Tab B now has stale lastStoredRaw; every mutation must fail with STORAGE_CHANGED
    const prefRes = repoB.updatePreferences({ simulatedOffline: true });
    expect(prefRes).toEqual({ ok: false, code: 'STORAGE_CHANGED' });
    expect(repoB.getRecoveryError()).toBe('STORAGE_CHANGED');
    expect(sharedStorage.raw()).toBe(tabARawAfterSync);

    const ctrlB = createVisitController({ persistence: repoB, clock: clk.clock, createId: idGenB });
    const ben1 = repoB.getSnapshot()!.beneficiaries[1]!;
    expect(ctrlB.start(ben1)).toBe(true);
    expect(ctrlB.getSnapshot().persistenceError).toBe('DRAFT_WRITE_FAILED');
    expect(sharedStorage.raw()).toBe(tabARawAfterSync);

    const vocabRes = repoB.updateVocabulary('asha-1', [], 0);
    expect(vocabRes).toEqual({ ok: false, code: 'STORAGE_CHANGED' });
    expect(sharedStorage.raw()).toBe(tabARawAfterSync);

    // Explicit reset on Tab B recovers and clears STORAGE_CHANGED
    const resetRes = repoB.reset();
    expect(resetRes).toEqual({ ok: true });
    expect(repoB.getRecoveryError()).toBeNull();
    expect(repoB.getSnapshot()!.savedVisits).toHaveLength(0);
  });

  it('stale Tab B does not silently succeed on no-op or idempotent verifyVisit after Tab A modified Storage', async () => {
    const sharedStorage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('tab-idem');

    const repoA = createLocalVisitRepository({ storage: sharedStorage, clock: clk.clock });
    const ctrlA = createVisitController({ persistence: repoA, clock: clk.clock, createId: idGen });
    const ben = repoA.getSnapshot()!.beneficiaries[0]!;
    const ctx = await driveNewVisitToReview(ctrlA, ben, clk);
    await ctrlA.finalize(ctx);
    ctrlA.closeReceipt();
    const runnerA = createSyncRunner({ repository: repoA, clock: clk.clock });
    clk.tick();
    await runnerA.run();

    // Verify in Tab A
    const remA = repoA.getSnapshot()!.remoteVisits[0]!;
    clk.tick();
    expect(repoA.verifyVisit({
      visitId: remA.id,
      revision: 1,
      expectedGeneration: repoA.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(remA),
    }).ok).toBe(true);

    // Open Tab B while already verified
    const repoB = createLocalVisitRepository({ storage: sharedStorage, clock: clk.clock });
    const remB = repoB.getSnapshot()!.remoteVisits[0]!;

    // Tab A makes another write (updates preferences)
    expect(repoA.updatePreferences({ simulatedOffline: true }).ok).toBe(true);

    // Tab B calls verifyVisit (idempotent path) or no-op discard after Tab A changed Storage -> must detect STORAGE_CHANGED
    const vB = repoB.verifyVisit({
      visitId: remB.id,
      revision: 1,
      expectedGeneration: repoB.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(remB),
    });
    expect(vB).toEqual({ ok: false, code: 'STORAGE_CHANGED' });
  });
});

describe('Section 15.7: reset() mid-flight during async finalize, submitTranscript, submitCorrection, and sync', () => {
  it('reset() mid-flight during async submitTranscript and submitCorrection ignores late parser callbacks', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('async-parse-reset');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });

    const fullGate = deferred<ReturnType<typeof parseVisit>>();
    const targetedGate = deferred<ReturnType<typeof parseTargetedField<'bp'>>>();

    const parser: VisitParserPort = {
      full: (_text, ctx) => fullGate.promise.then((res) => ({ ...res, origin: ctx.origin as typeof res.origin })),
      targeted: ((field, text, ctx) => {
        if (field === 'bp') {
          return targetedGate.promise.then((res) => ({
            ...res,
            origin: ctx.origin as typeof res.origin,
          })) as ReturnType<VisitParserPort['targeted']>;
        }
        return parseTargetedField(field, text, ctx);
      }) as VisitParserPort['targeted'],
    };

    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen, parser });
    const ben = repo.getSnapshot()!.beneficiaries[0]!;
    expect(ctrl.start(ben)).toBe(true);
    const ctx1 = ctrl.getSnapshot().context!;
    expect(ctrl.consent('granted', ctx1)).toBe(true);

    // 1. Mid-flight reset during full submitTranscript
    const submitPromise = ctrl.submitTranscript(VALID_TRANSCRIPTS[0], 'typed', ctx1);
    expect(ctrl.getSnapshot().phase).toBe('processing');
    expect(ctrl.reset()).toBe(true);
    expect(ctrl.getSnapshot().phase).toBe('idle');
    expect(repo.getSnapshot()!.workingDraft).toBeNull();

    // Resolve delayed parser
    fullGate.resolve(parseVisit(VALID_TRANSCRIPTS[0], {
      draft: {
        id: 'x',
        revision: 1,
        beneficiaryId: ben.id,
        visitType: 'ANC',
        ancStage: ben.ancStage,
        visitDate: '2026-11-27',
      },
      source: 'typed',
    }));
    await submitPromise;
    expect(ctrl.getSnapshot().phase).toBe('idle');
    expect(ctrl.getSnapshot().engine).toBeNull();
    expect(repo.getSnapshot()!.workingDraft).toBeNull();

    // 2. Mid-flight reset during targeted submitCorrection
    const ctrl2 = createVisitController({
      persistence: repo,
      clock: clk.clock,
      createId: idGen,
      parser: {
        full: parseVisit,
        targeted: ((field, text, ctx) => {
          if (field === 'bp') {
            return targetedGate.promise.then((res) => ({
              ...res,
              origin: ctx.origin as typeof res.origin,
            })) as ReturnType<VisitParserPort['targeted']>;
          }
          return parseTargetedField(field, text, ctx);
        }) as VisitParserPort['targeted'],
      },
    });
    expect(ctrl2.start(ben)).toBe(true);
    const ctx2 = ctrl2.getSnapshot().context!;
    expect(ctrl2.consent('granted', ctx2)).toBe(true);
    await ctrl2.submitTranscript(PARTIAL_TRANSCRIPTS[0], 'typed', ctx2);
    expect(ctrl2.editField('bp', ctx2)).toBe(true);
    const origin = ctrl2.getSnapshot().engine!.activeParseRequest!;
    expect(origin.kind).toBe('targeted');
    if (origin.kind !== 'targeted') throw new Error('Expected targeted');
    const corrPromise = ctrl2.submitCorrection('122 by 82', 'typed', origin.origin);
    expect(ctrl2.reset()).toBe(true);

    targetedGate.resolve(parseTargetedField('bp', '122 by 82', {
      draft: {
        id: ctx2.draftId,
        revision: 1,
        beneficiaryId: ben.id,
        visitType: 'ANC',
        ancStage: ben.ancStage,
        visitDate: '2026-11-27',
      },
      source: 'typed',
    }));
    await corrPromise;
    expect(ctrl2.getSnapshot().phase).toBe('idle');
    expect(repo.getSnapshot()!.workingDraft).toBeNull();
  });

  it('reset() mid-flight during async finalize (memory & durable) and runner.run() never resurrects wiped records', async () => {
    // 1. Memory repository delayed accept + reset() mid-flight
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('async-fin-mem');
    const memRepo = createInMemoryVisitRepository({ clock: clk.clock });
    const acceptGate = deferred<Awaited<ReturnType<typeof memRepo.accept>>>();
    const delayedMemRepo = {
      ...memRepo,
      accept: async () => {
        const res = await acceptGate.promise;
        return res;
      },
    };
    const memCtrl = createVisitController({ repository: delayedMemRepo, clock: clk.clock, createId: idGen });
    const ben = createBeneficiaries(clk.clock)[0]!;
    const ctxMem = await driveNewVisitToReview(memCtrl, ben, clk);

    const finMemPromise = memCtrl.finalize(ctxMem);
    expect(memCtrl.getSnapshot().phase).toBe('finalizing');
    expect(memCtrl.reset()).toBe(true);

    // Simulate original accept resolving after reset
    const dummyCand = buildDirectFinalizationCandidate(ben, clk, idGen);
    const origReceipt = {
      ok: true as const,
      duplicate: false,
      receipt: {
        visit: dummyCand.visit,
        sessionId: ctxMem.sessionId,
        finalizedAt: clk.clock().toISOString(),
        storage: 'memory' as const,
      },
    };
    acceptGate.resolve(origReceipt);
    await finMemPromise;
    expect(memCtrl.getSnapshot().phase).toBe('idle');
    expect(memCtrl.getSnapshot().receipt).toBeNull();

    // 2. Durable persistence delayed wrapper + reset() mid-flight
    const storage = new MockStorage();
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const durableGate = deferred<void>();
    const delayedPersistence: LocalVisitRepository = {
      ...repo,
      async accept(cand) {
        await durableGate.promise;
        return repo.accept(cand);
      },
    };
    const ctrl = createVisitController({ persistence: delayedPersistence, clock: clk.clock, createId: idGen });
    const ben0 = repo.getSnapshot()!.beneficiaries[0]!;
    const ctxDur = await driveNewVisitToReview(ctrl, ben0, clk);

    const finDurPromise = ctrl.finalize(ctxDur);
    expect(ctrl.getSnapshot().phase).toBe('finalizing');
    expect(ctrl.reset()).toBe(true);

    durableGate.resolve();
    await finDurPromise;
    expect(ctrl.getSnapshot().phase).toBe('idle');
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(0);
    expect(repo.getSnapshot()!.outbox).toHaveLength(0);
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);

    // 3. Delayed remote.upsert in runner.run() + repository.reset() mid-flight
    const ctrlSync = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const ctxSync = await driveNewVisitToReview(ctrlSync, ben0, clk);
    await ctrlSync.finalize(ctxSync);
    ctrlSync.closeReceipt();

    const remoteGate = deferred<SyncAcknowledgment>();
    let abortObserved = false;
    const runner = createSyncRunner({
      repository: repo,
      clock: clk.clock,
      remote: {
        upsert(visit, signal) {
          signal?.addEventListener('abort', () => { abortObserved = true; });
          return remoteGate.promise.then(() => ({ visitId: visit.id, revision: visit.revision }));
        },
      },
    });

    const syncPromise = runner.run();
    await Promise.resolve();
    await Promise.resolve();
    expect(runner.getState().running).toBe(true);

    // Reset repository mid-flight while upsert is pending
    expect(repo.reset().ok).toBe(true);
    expect(abortObserved).toBe(true);

    // Late upsert resolves after reset
    remoteGate.resolve({ visitId: 'stale', revision: 1 });
    await syncPromise;

    expect(runner.getState().running).toBe(false);
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(0);
    expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);
    expect(repo.getSnapshot()!.outbox).toHaveLength(0);

    // 4. Synchronous reset immediately after runner.run() before microtask runs
    const ctxSync2 = await driveNewVisitToReview(ctrlSync, ben0, clk);
    await ctrlSync.finalize(ctxSync2);
    ctrlSync.closeReceipt();
    let upsertInvoked = false;
    const runner2 = createSyncRunner({
      repository: repo,
      clock: clk.clock,
      remote: {
        async upsert(visit) {
          upsertInvoked = true;
          return { visitId: visit.id, revision: visit.revision };
        },
      },
    });
    const immediateRun = runner2.run();
    expect(repo.reset().ok).toBe(true);
    await immediateRun;
    expect(upsertInvoked).toBe(false);
    expect(repo.getSnapshot()!.savedVisits).toHaveLength(0);
  });
});

describe('Section 15.8: Duplicate follow-up completion & revision overwrite attacks', () => {
  it('blocks duplicate follow-up completion on same taskId, stale revision, and cross-beneficiary links', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('fu-attack');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });

    const ben0 = repo.getSnapshot()!.beneficiaries[0]!;
    const ben1 = repo.getSnapshot()!.beneficiaries[1]!;

    const ctx1 = await driveNewVisitToReview(ctrl, ben0, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    const srcVisit = repo.getSnapshot()!.savedVisits[0]!;
    const canonicalTask: FollowUpDraftLink = {
      taskId: followUpTaskId(srcVisit.id),
      sourceVisitId: srcVisit.id,
      sourceRevision: srcVisit.revision,
      dueDate: srcVisit.followUpDate.value!,
    };

    // Cross-beneficiary follow-up rejected
    expect(ctrl.startFollowUp(ben1, canonicalTask)).toBe(false);

    // Complete follow-up once
    expect(ctrl.startFollowUp(ben0, canonicalTask)).toBe(true);
    const ctxFu1 = await driveNewVisitToReview(ctrl, ben0, clk);
    await ctrl.finalize(ctxFu1);
    expect(ctrl.getSnapshot().phase).toBe('finalized');
    ctrl.closeReceipt();
    expect(repo.getSnapshot()!.followUpCompletions).toHaveLength(1);

    // Second completion for same taskId rejected with FOLLOW_UP_ALREADY_COMPLETED
    expect(ctrl.startFollowUp(ben0, canonicalTask)).toBe(true);
    const ctxFu2 = await driveNewVisitToReview(ctrl, ben0, clk);
    await ctrl.finalize(ctxFu2);
    expect(ctrl.getSnapshot().phase).toBe('review');
    expect(ctrl.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(ctrl.getSnapshot().staleFollowUpRecovery).toBe(true);
    expect(repo.getSnapshot()!.followUpCompletions).toHaveLength(1);
    expect(ctrl.discard()).toBe(true);

    // Stale sourceRevision after source visit is revised (r1 -> r2)
    const ctxSrcB = await driveNewVisitToReview(ctrl, ben1, clk);
    await ctrl.finalize(ctxSrcB);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    const srcB1 = repo.getSnapshot()!.remoteVisits.find((v) => v.beneficiaryId === ben1.id)!;
    const staleTask: FollowUpDraftLink = {
      taskId: followUpTaskId(srcB1.id),
      sourceVisitId: srcB1.id,
      sourceRevision: 1,
      dueDate: srcB1.followUpDate.value!,
    };
    const req = repo.requestCorrection({
      visitId: srcB1.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(srcB1),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-fu-stale',
      fields: ['followUpDate'],
      reason: 'Change follow-up date',
    });
    if (!req.ok) throw new Error('Expected request ok');
    expect(ctrl.startCorrection(srcB1, req.request)).toBe(true);
    const ctxCorrB = ctrl.getSnapshot().context!;
    ctrl.editCandidate('followUpDate', {
      value: '2026-12-10',
      state: 'needs_confirmation',
      source: 'typed',
      evidence: ['2026-12-10'],
      version: 0,
      confirmedVersion: null,
      confirmedAt: null,
    }, ctxCorrB);
    clk.tick();
    ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    ctrl.continue(ctxCorrB);
    clk.tick();
    ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctxCorrB);
    clk.tick();
    await ctrl.finalize(ctxCorrB);
    ctrl.closeReceipt();

    // Now start follow-up linking stale r1 and verify accept blocks with staleFollowUpRecovery
    expect(ctrl.startFollowUp(ben1, staleTask)).toBe(true);
    const ctxFuStale = await driveNewVisitToReview(ctrl, ben1, clk);
    await ctrl.finalize(ctxFuStale);
    expect(ctrl.getSnapshot().phase).toBe('review');
    expect(ctrl.getSnapshot().staleFollowUpRecovery).toBe(true);

    // Clearing the stale follow-up link allows saving the new encounter cleanly without completion
    expect(ctrl.clearFollowUpLink(ctxFuStale)).toBe(true);
    await ctrl.finalize(ctxFuStale);
    expect(ctrl.getSnapshot().phase).toBe('finalized');
    expect(repo.getSnapshot()!.followUpCompletions).toHaveLength(1);
  });

  it('blocks duplicate follow-up completion attack via spoofed distinct taskId for the same sourceVisitId', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('fu-spoof');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const ben = repo.getSnapshot()!.beneficiaries[0]!;

    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    const srcVisit = repo.getSnapshot()!.savedVisits[0]!;

    // Attacker uses custom taskId first; persistence must reject non-canonical taskId and leave completion unrecorded
    expect(ctrl.startFollowUp(ben, {
      taskId: 'spoofed-task-id-1',
      sourceVisitId: srcVisit.id,
      sourceRevision: srcVisit.revision,
      dueDate: srcVisit.followUpDate.value!,
    })).toBe(true);
    const ctxA = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctxA);
    expect(ctrl.getSnapshot().phase).toBe('review');
    expect(repo.getSnapshot()!.followUpCompletions ?? []).toHaveLength(0);
    expect(ctrl.discard()).toBe(true);

    expect(ctrl.startFollowUp(ben, {
      taskId: followUpTaskId(srcVisit.id),
      sourceVisitId: srcVisit.id,
      sourceRevision: srcVisit.revision,
      dueDate: srcVisit.followUpDate.value!,
    })).toBe(true);
    const ctxB = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctxB);

    // Invariant 8: A single sourceVisitId cannot produce duplicate follow-up completions
    const completionsForSrc = (repo.getSnapshot()!.followUpCompletions ?? [])
      .filter((c) => c.sourceVisitId === srcVisit.id);
    expect(completionsForSrc.length).toBeLessThanOrEqual(1);
    for (const c of completionsForSrc) {
      expect(c.taskId).toBe(followUpTaskId(c.sourceVisitId));
    }
  });

  it('blocks revision overwrite attacks via transaction() and forged accept/commitCorrection payloads', async () => {
    const storage = new MockStorage();
    const clk = new AdvancingClock();
    const idGen = makeIdGenerator('rev-overwrite');
    const repo = createLocalVisitRepository({ storage, clock: clk.clock });
    const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
    const runner = createSyncRunner({ repository: repo, clock: clk.clock });
    const ben = repo.getSnapshot()!.beneficiaries[0]!;

    const ctx1 = await driveNewVisitToReview(ctrl, ben, clk);
    await ctrl.finalize(ctx1);
    ctrl.closeReceipt();
    clk.tick();
    await runner.run();

    const r1Saved = repo.getSnapshot()!.savedVisits[0]!;
    const req = repo.requestCorrection({
      visitId: r1Saved.id,
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(r1Saved),
      expectedGeneration: repo.getGeneration(),
      requestId: 'req-ow',
      fields: ['bp'],
      reason: 'Check BP',
    });
    if (!req.ok) throw new Error('Expected request ok');
    expect(ctrl.startCorrection(r1Saved, req.request)).toBe(true);
    const ctx2 = ctrl.getSnapshot().context!;
    ctrl.editCandidate('bp', {
      value: { systolic: 116, diastolic: 74 },
      state: 'needs_confirmation',
      source: 'typed',
      evidence: ['116/74'],
      version: 0,
      confirmedVersion: null,
      confirmedAt: null,
    }, ctx2);
    clk.tick();
    ctrl.confirm({ ...ctrl.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    ctrl.continue(ctx2);
    clk.tick();
    ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx2);
    clk.tick();
    await ctrl.finalize(ctx2);
    ctrl.closeReceipt();

    const r1ArchivedBefore = repo.getSnapshot()!.revisionHistory![0]!;
    expect(sameImmutableVisit(r1ArchivedBefore, r1Saved)).toBe(true);

    // Attack 1: transaction() attempts to mutate revisionHistory
    expect(repo.transaction((s) => ({
      ...s,
      revisionHistory: s.revisionHistory!.map((h) => ({ ...h, notes: 'tampered' })),
    })).ok).toBe(false);

    // Attack 2: transaction() attempts to mutate clinical field on savedVisits
    expect(repo.transaction((s) => ({
      ...s,
      savedVisits: s.savedVisits.map((v) => ({ ...v, notes: 'tampered' })),
    })).ok).toBe(false);

    // Attack 3: transaction() attempts to delete revisionLinks or followUpCompletions
    expect(repo.transaction((s) => ({
      ...s,
      revisionLinks: [],
    })).ok).toBe(false);

    // Attack 4: saveDraft with r1 visit ID without correction metadata is blocked
    const forgedCand = buildDirectFinalizationCandidate(ben, clk, idGen);
    expect(repo.saveDraft({
      visit: { ...forgedCand.visit, id: r1Saved.id },
      transcriptInput: 'tamper',
      submittedTranscript: 'tamper',
      inputMode: 'typed',
      step: 'review',
      updatedAt: clk.clock().toISOString(),
    }).ok).toBe(false);

    // Attack 5: unconfirmed required field rejected directly by repository.accept
    const unconfirmedCand: FinalizationCandidate = freezeClone({
      ...forgedCand,
      visit: {
        ...forgedCand.visit,
        bp: { ...forgedCand.visit.bp, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null },
      },
    });
    const unconfirmedAccept = await repo.accept(unconfirmedCand);
    expect(unconfirmedAccept.ok).toBe(false);

    expect(sameImmutableVisit(repo.getSnapshot()!.revisionHistory![0]!, r1Saved)).toBe(true);
  });
});

// ============================================================================
// PART B: Randomized Property / Fuzz Testing (>= 220 Seeds, 9 Invariants/Step)
// ============================================================================

type ArchiveRecord = {
  clinicalKey: string;
  savedAt: string;
};

type FuzzTracker = {
  seenRevisions: Map<string, ArchiveRecord>;
  archivedRevisions: Map<string, ArchiveRecord>;
  staleGenerations: Set<number>;
  staleRepoChecks: Array<{ repo: LocalVisitRepository; staleGen: number }>;
  staleContexts: VisitSessionContext[];
};

function assertAllNineInvariants(
  repo: LocalVisitRepository,
  ctrl: VisitController,
  tracker: FuzzTracker,
  today: string,
  stepLabel: string,
): void {
  const recoveryError = repo.getRecoveryError();
  expect(recoveryError, `Recovery error at ${stepLabel}`).toBeNull();
  const snap = repo.getSnapshot();
  expect(snap, `Snapshot null at ${stepLabel}`).not.toBeNull();
  if (!snap) return;

  // Schema validity gate
  expect(isCanonicalPersistedSnapshot(snap), `Invalid canonical snapshot at ${stepLabel}`).toBe(true);

  const benById = new Map(snap.beneficiaries.map((b) => [b.id, b]));
  const history = snap.revisionHistory ?? [];
  const links = snap.revisionLinks ?? [];
  const requests = snap.correctionRequests ?? [];
  const completions = snap.followUpCompletions ?? [];
  const allCommitted = [...snap.savedVisits, ...history, ...snap.remoteVisits];

  // Invariant 1: A saved record belongs to exactly one beneficiary.
  expect(new Set(snap.savedVisits.map((v) => v.id)).size, `Dup saved ID at ${stepLabel}`).toBe(snap.savedVisits.length);
  expect(new Set(snap.remoteVisits.map((v) => v.id)).size, `Dup remote ID at ${stepLabel}`).toBe(snap.remoteVisits.length);
  const byLineage = new Map<string, Visit[]>();
  for (const v of allCommitted) {
    const ben = benById.get(v.beneficiaryId);
    expect(ben, `Unknown beneficiary ${v.beneficiaryId} at ${stepLabel}`).toBeDefined();
    expect(v.ancStage, `Stage mismatch at ${stepLabel}`).toBe(ben!.ancStage);
    const list = byLineage.get(v.id) ?? [];
    list.push(v);
    byLineage.set(v.id, list);
  }
  for (const [vid, group] of byLineage) {
    const first = group[0]!;
    for (const v of group) {
      expect(v.beneficiaryId, `Cross-beneficiary lineage ${vid} at ${stepLabel}`).toBe(first.beneficiaryId);
      expect(v.ancStage, `Cross-stage lineage ${vid} at ${stepLabel}`).toBe(first.ancStage);
      expect(v.visitDate, `Cross-date lineage ${vid} at ${stepLabel}`).toBe(first.visitDate);
      expect(v.createdAt, `Cross-createdAt lineage ${vid} at ${stepLabel}`).toBe(first.createdAt);
    }
  }

  // Invariant 2: A logical visit cannot produce duplicate claims.
  const months = new Set([today.slice(0, 7), ...snap.savedVisits.map((v) => v.visitDate.slice(0, 7))]);
  for (const month of months) {
    const monthly = selectMonthlyClaims(snap.savedVisits, month);
    const readiness = selectClaimReadiness(snap.savedVisits, month, requests);
    const combinedReadiness = selectClaimReadiness(allCommitted, month, requests);

    for (const summary of [monthly, readiness, combinedReadiness]) {
      expect(summary.excludedVisitIds, `Excluded visits at ${stepLabel}`).toEqual([]);
      expect(summary.totals.recorded).toBe(
        summary.totals.localQueued + summary.totals.syncedPending + summary.totals.verified,
      );
      expect(summary.totals.claimReady).toBe(summary.totals.verified);
    }
    expect(readiness.items).toHaveLength(readiness.totals.recorded);
    expect(new Set(readiness.items.map((i) => i.visitId)).size).toBe(readiness.items.length);
    expect(combinedReadiness.items).toHaveLength(combinedReadiness.totals.recorded);
    expect(new Set(combinedReadiness.items.map((i) => i.visitId)).size).toBe(combinedReadiness.items.length);
    // Combined across savedVisits + revisionHistory + remoteVisits must equal canonical savedVisits totals
    expect(combinedReadiness.totals).toEqual(readiness.totals);
  }

  // Invariant 3: Unconfirmed required values cannot be saved.
  for (const v of allCommitted) {
    expect(v.status).toBe('saved');
    expect(isISODate(v.visitDate)).toBe(true);
    expect(isUTCInstant(v.savedAt)).toBe(true);
    for (const reqField of REQUIRED_FIELD_ORDER) {
      const f = v[reqField];
      expect(f.state, `Unconfirmed ${reqField} in ${v.id}:r${v.revision} at ${stepLabel}`).toBe('confirmed');
      expect(f.value).not.toBeNull();
      expect(f.confirmedVersion).toBe(f.version);
      expect(isUTCInstant(f.confirmedAt)).toBe(true);
      expect(validateClinicalField(reqField, f.value, v.visitDate).valid).toBe(true);
    }
  }

  // Invariant 4: A stale revision (r1 when r2 exists) cannot be verified or become claim-ready.
  for (const v of allCommitted) {
    if (v.verificationStatus === 'verified') {
      expect(v.verifiedRevision).toBe(v.revision);
    }
  }
  for (const current of snap.savedVisits) {
    const olderRevs = history.filter((h) => h.id === current.id);
    for (const old of olderRevs) {
      expect(old.revision).toBeLessThan(current.revision);
      expect(old.verificationStatus).not.toBe('verified');
    }
    const openReq = requests.find((r) => r.visitId === current.id && r.status !== 'resolved_after_sync');
    if (openReq) {
      expect(current.verificationStatus).not.toBe('verified');
      const rem = snap.remoteVisits.find((r) => r.id === current.id);
      expect(rem?.verificationStatus).not.toBe('verified');
      const monthClaims = selectMonthlyClaims(allCommitted, current.visitDate.slice(0, 7));
      const item = selectClaimReadiness(allCommitted, current.visitDate.slice(0, 7), requests)
        .items.find((i) => i.visitId === current.id);
      if (item) {
        expect(item.category).not.toBe('verified');
        expect(item.reason).not.toBe('documentation_ready');
      }
      void monthClaims;
    }
  }

  // Invariant 5: Working drafts do not enter completed-record calculations.
  if (snap.workingDraft) {
    const draft = snap.workingDraft;
    expect(draft.visit.status).toBe('working');
    expect(draft.visit.savedAt).toBeNull();
    expect(draft.visit.syncStatus).toBe('not_queued');
    if (!draft.correction) {
      expect(snap.savedVisits.some((v) => v.id === draft.visit.id)).toBe(false);
      expect(snap.remoteVisits.some((v) => v.id === draft.visit.id)).toBe(false);
      expect(history.some((v) => v.id === draft.visit.id)).toBe(false);
      expect(snap.outbox.some((o) => o.visitId === draft.visit.id)).toBe(false);
      const mem = selectPatientMemory(draft.visit.beneficiaryId, snap.savedVisits, today);
      expect(mem.visits.some((v) => v.visitId === draft.visit.id)).toBe(false);
    } else {
      expect(snap.savedVisits.some((v) => v.id === draft.visit.id && v.revision === draft.visit.revision)).toBe(false);
      expect(snap.remoteVisits.some((v) => v.id === draft.visit.id && v.revision === draft.visit.revision)).toBe(false);
      expect(history.some((v) => v.id === draft.visit.id && v.revision === draft.visit.revision)).toBe(false);
    }
  }
  const briefing = selectDailyBriefing(snap, today);
  expect(briefing.available).toBe(true);
  if (briefing.available) {
    expect(briefing.monthlyExcludedCount).toBe(0);
    expect(briefing.excludedTodayCount).toBe(0);
  }

  // Invariant 6: Unsynchronized records do not enter ANM remote view.
  const remoteSel = selectRemoteVisits(snap);
  const pendingSel = selectPendingReviewVisits(snap);
  expect(remoteSel.every((v) => v.syncStatus === 'synced')).toBe(true);
  expect(pendingSel.every((v) => v.syncStatus === 'synced' && v.verificationStatus === 'pending')).toBe(true);
  for (const local of snap.savedVisits) {
    const rem = snap.remoteVisits.find((r) => r.id === local.id);
    if (local.syncStatus !== 'synced') {
      if (local.revision === 1) {
        expect(rem).toBeUndefined();
      } else if (rem) {
        expect(rem.revision).toBeLessThan(local.revision);
        const archived = history.find((h) => h.id === rem.id && h.revision === rem.revision);
        expect(archived).toBeDefined();
        expect(sameImmutableVisit(rem, archived!)).toBe(true);
      }
    } else {
      expect(rem).toBeDefined();
      expect(rem!.revision).toBe(local.revision);
      expect(sameImmutableVisit(rem!, local)).toBe(true);
    }
  }

  // Invariant 7: Historical revisions (revisionHistory) are never silently overwritten.
  for (const [key, prevRecord] of tracker.archivedRevisions) {
    const [vid, revStr] = key.split(':');
    const rev = Number(revStr);
    const archived = history.find((h) => h.id === vid && h.revision === rev);
    expect(archived, `Archived ${key} disappeared at ${stepLabel}`).toBeDefined();
    expect(immutableClinicalKey(archived!)).toBe(prevRecord.clinicalKey);
    expect(archived!.savedAt).toBe(prevRecord.savedAt);
  }
  for (const v of snap.savedVisits) {
    const key = `${v.id}:${v.revision}`;
    const cKey = immutableClinicalKey(v);
    const prev = tracker.seenRevisions.get(key);
    if (prev) {
      expect(cKey).toBe(prev.clinicalKey);
      expect(v.savedAt).toBe(prev.savedAt);
    } else {
      tracker.seenRevisions.set(key, { clinicalKey: cKey, savedAt: v.savedAt! });
    }
  }
  for (const h of history) {
    const key = `${h.id}:${h.revision}`;
    const cKey = immutableClinicalKey(h);
    const prev = tracker.seenRevisions.get(key);
    if (prev) {
      expect(cKey).toBe(prev.clinicalKey);
      expect(h.savedAt).toBe(prev.savedAt);
    } else {
      tracker.seenRevisions.set(key, { clinicalKey: cKey, savedAt: h.savedAt! });
    }
    if (!tracker.archivedRevisions.has(key)) {
      tracker.archivedRevisions.set(key, { clinicalKey: cKey, savedAt: h.savedAt! });
    }
  }
  for (const link of links) {
    expect(link.revision).toBe(link.previousRevision + 1);
  }

  // Invariant 8: A completed follow-up points to an existing saved visit & canonical source revision.
  const tasks = selectFollowUpTasks(snap.savedVisits, requests, completions, today);
  const seenFuSources = new Set<string>();
  for (const comp of completions) {
    expect(seenFuSources.has(comp.sourceVisitId)).toBe(false);
    seenFuSources.add(comp.sourceVisitId);
    expect(comp.taskId).toBe(followUpTaskId(comp.sourceVisitId));
    const src = snap.savedVisits.find((v) => v.id === comp.sourceVisitId);
    const by = snap.savedVisits.find((v) => v.id === comp.completedByVisitId);
    expect(src).toBeDefined();
    expect(by).toBeDefined();
    expect(src!.id).not.toBe(by!.id);
    expect(src!.beneficiaryId).toBe(by!.beneficiaryId);
    expect(comp.sourceRevisionAtCompletion).toBeGreaterThanOrEqual(1);
    expect(comp.sourceRevisionAtCompletion).toBeLessThanOrEqual(src!.revision);
    const canonicalAtRev = src!.revision === comp.sourceRevisionAtCompletion
      ? src!
      : history.find((h) => h.id === comp.sourceVisitId && h.revision === comp.sourceRevisionAtCompletion);
    expect(canonicalAtRev).toBeDefined();
    expect(canonicalAtRev!.followUpDate.state).toBe('confirmed');
    expect(canonicalAtRev!.followUpDate.value).toBe(comp.dueDateAtCompletion);
    const task = tasks.find((t) => t.sourceVisitId === comp.sourceVisitId);
    expect(task?.status).toBe('completed');
    expect(task?.completedByVisitId).toBe(comp.completedByVisitId);
  }

  // Invariant 9: Reset invalidates stale generations & controller contexts cleanly.
  const currentGen = repo.getGeneration();
  for (const staleGen of tracker.staleGenerations) {
    expect(staleGen).toBeLessThan(currentGen);
    expect(repo.transaction((s) => s, staleGen)).toEqual({ ok: false, code: 'STALE_GENERATION' });
  }
  for (const oldCheck of tracker.staleRepoChecks) {
    expect(oldCheck.staleGen).toBeLessThan(oldCheck.repo.getGeneration());
    expect(oldCheck.repo.transaction((s) => s, oldCheck.staleGen)).toEqual({ ok: false, code: 'STALE_GENERATION' });
  }
  for (const staleCtx of tracker.staleContexts) {
    expect(ctrl.consent('granted', staleCtx)).toBe(false);
    expect(ctrl.setTranscriptInput('stale', staleCtx)).toBe(false);
    expect(ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, staleCtx)).toBe(false);
  }
}

describe('Section 15 Randomized Property / Fuzz Testing (>= 220 Seeds)', () => {
  const SEED_COUNT = 240;
  const STEPS_PER_SEED = 26;

  it(`preserves all 9 Section 15 invariants across ${SEED_COUNT} multi-step randomized operation seeds`, async () => {
    let totalStepsExecuted = 0;

    for (let seed = 1; seed <= SEED_COUNT; seed += 1) {
      const rng = mulberry32(seed * 2654435761 + 17);
      const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]!;
      const clk = new AdvancingClock();
      const idGen = makeIdGenerator(`s${seed}`);
      const storage = new MockStorage();

      let repo = createLocalVisitRepository({ storage, clock: clk.clock });
      let ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
      let remoteShouldFail = false;
      const makeRunner = (r: LocalVisitRepository) => {
        const sim = createSimulatedRemoteAdapter(r);
        return createSyncRunner({
          repository: r,
          clock: clk.clock,
          remote: {
            async upsert(visit, signal) {
              if (remoteShouldFail) throw new Error('Simulated transient network failure');
              return sim.upsert(visit, signal);
            },
          },
        });
      };
      let runner = makeRunner(repo);

      const tracker: FuzzTracker = {
        seenRevisions: new Map(),
        archivedRevisions: new Map(),
        staleGenerations: new Set(),
        staleRepoChecks: [],
        staleContexts: [],
      };
      const today = '2026-11-27';

      for (let step = 0; step < STEPS_PER_SEED; step += 1) {
        totalStepsExecuted += 1;
        clk.tick(500);
        const snap = repo.getSnapshot()!;
        const cSnap = ctrl.getSnapshot();
        const opRoll = rng();

        // Build eligible actions weighted toward deep multi-stage exploration + occasional adversarial calls
        type OpName =
          | 'start'
          | 'consent'
          | 'submitTranscript'
          | 'confirm'
          | 'targetedOrManual'
          | 'resolveOptional'
          | 'editNotes'
          | 'acknowledge'
          | 'finalize'
          | 'sync'
          | 'deliverCorrections'
          | 'requestCorrection'
          | 'startCorrection'
          | 'confirmCorrectionUnchanged'
          | 'verify'
          | 'startFollowUp'
          | 'updateVocabulary'
          | 'toggleOffline'
          | 'reload'
          | 'reset';

        const candidates: OpName[] = [];

        if (cSnap.phase === 'idle') {
          candidates.push('start', 'start');
          const openFollowUps = selectFollowUpTasks(
            snap.savedVisits,
            snap.correctionRequests ?? [],
            snap.followUpCompletions ?? [],
            today,
          ).filter((t) => t.status !== 'completed');
          if (openFollowUps.length > 0 && !snap.workingDraft) {
            candidates.push('startFollowUp', 'startFollowUp');
          }
          const deliveredReqs = (snap.correctionRequests ?? []).filter(
            (r) => r.deliveredToLocal && r.status === 'requested',
          );
          if (deliveredReqs.length > 0 && !snap.workingDraft) {
            candidates.push('startCorrection', 'startCorrection', 'startCorrection');
          }
        } else if (cSnap.phase === 'consent_required') {
          candidates.push('consent', 'consent');
        } else if (cSnap.phase === 'ready' || cSnap.phase === 'error') {
          candidates.push('submitTranscript', 'submitTranscript', 'submitTranscript');
        } else if (cSnap.phase === 'extracted') {
          candidates.push('confirm', 'submitTranscript', 'confirmCorrectionUnchanged');
        } else if (cSnap.phase === 'confirming') {
          candidates.push('confirm', 'confirm', 'confirm', 'confirmCorrectionUnchanged');
        } else if (cSnap.phase === 'asking_missing' || cSnap.phase === 'correcting' || cSnap.phase === 'manual_field_entry') {
          candidates.push('targetedOrManual', 'targetedOrManual');
        } else if (cSnap.phase === 'reviewing_optional') {
          candidates.push('resolveOptional', 'resolveOptional', 'editNotes', 'confirmCorrectionUnchanged');
        } else if (cSnap.phase === 'review') {
          if (!cSnap.eligibility.eligible) {
            candidates.push('acknowledge', 'acknowledge', 'confirmCorrectionUnchanged', 'editNotes');
          } else {
            candidates.push('finalize', 'finalize', 'finalize');
          }
        } else if (cSnap.phase === 'finalized') {
          candidates.push('start', 'startFollowUp', 'startCorrection', 'sync');
        }

        if (snap.outbox.length > 0 || (snap.correctionRequests ?? []).some((r) => !r.deliveredToLocal)) {
          candidates.push('sync', 'sync');
        }
        if ((snap.correctionRequests ?? []).some((r) => !r.deliveredToLocal)) {
          candidates.push('deliverCorrections');
        }
        const pendingRemote = snap.remoteVisits.filter((v) => v.verificationStatus === 'pending');
        if (pendingRemote.length > 0) {
          candidates.push('verify', 'requestCorrection');
        }
        candidates.push('updateVocabulary');
        if (opRoll < 0.08) candidates.push('reload');
        if (opRoll < 0.05) candidates.push('toggleOffline');
        if (step > 4 && opRoll < 0.04) candidates.push('reset');

        const op = pick(candidates);

        switch (op) {
          case 'start': {
            if (ctrl.getSnapshot().phase === 'finalized') ctrl.closeReceipt();
            const ben = pick(snap.beneficiaries);
            ctrl.start(ben);
            break;
          }
          case 'consent': {
            const ctx = ctrl.getSnapshot().context;
            if (ctx) {
              ctrl.consent(rng() < 0.85 ? 'granted' : 'declined', ctx);
            }
            break;
          }
          case 'submitTranscript': {
            const ctx = ctrl.getSnapshot().context;
            if (ctx) {
              const text = rng() < 0.8 ? pick(VALID_TRANSCRIPTS) : pick(PARTIAL_TRANSCRIPTS);
              const source = ctrl.getSnapshot().consent === 'granted' && rng() < 0.4 ? 'browser' : 'typed';
              await ctrl.submitTranscript(text, source, ctx);
            }
            break;
          }
          case 'confirm': {
            const cur = ctrl.getSnapshot();
            if (cur.phase === 'extracted' && cur.context) {
              ctrl.continue(cur.context);
            } else if (cur.phase === 'confirming' && cur.engine?.activePrompt) {
              const reply = rng() < 0.88 ? 'हाँ' : 'नहीं';
              ctrl.confirm({ ...cur.engine.activePrompt, response: reply });
            }
            break;
          }
          case 'targetedOrManual': {
            const cur = ctrl.getSnapshot();
            const active = cur.engine?.activeParseRequest;
            if (active?.kind === 'targeted') {
              const f = active.origin.field;
              const text = f === 'bp'
                ? pick(['120 by 80', '132 by 86', '118 by 76'])
                : f === 'monthsPregnant'
                  ? pick(['6 mahine', '7 mahine', '8 mahine'])
                  : pick(['ek hafte baad', 'kal', '10 din baad']);
              await ctrl.submitCorrection(text, 'typed', active.origin);
            }
            break;
          }
          case 'resolveOptional': {
            const cur = ctrl.getSnapshot();
            const clar = cur.summary?.optionalClarifications[0];
            if (clar && cur.engine && cur.context) {
              ctrl.resolveFinding({
                draftId: cur.context.draftId,
                beneficiaryId: cur.context.beneficiaryId,
                sessionId: cur.context.sessionId,
                field: clar.field,
                fieldVersion: cur.engine.visit[clar.field].version,
                concept: clar.concept,
                resolution: pick(['present', 'absent', 'unresolved'] as const),
                source: 'typed',
                evidence: 'Clarified in fuzz',
              });
            } else if (cur.context) {
              ctrl.continue(cur.context);
            }
            break;
          }
          case 'editNotes': {
            const cur = ctrl.getSnapshot();
            if (cur.context) {
              ctrl.editNotes(`Note step ${step}`, cur.context);
            }
            break;
          }
          case 'confirmCorrectionUnchanged': {
            const cur = ctrl.getSnapshot();
            if (cur.correctionMeta && cur.context) {
              const pendingFields = cur.correctionMeta.request.fields.filter(
                (f) => !cur.correctionMeta!.resolutions[f],
              );
              const f = pendingFields[0] ?? cur.correctionMeta.request.fields[0]!;
              if (f === 'notes') {
                if (cur.phase === 'reviewing_optional' || cur.phase === 'review') {
                  ctrl.confirmCorrectionUnchanged('notes', 'Notes verified unchanged', cur.context);
                }
              } else if (f === 'symptoms' || f === 'medicinesGiven') {
                if (cur.phase === 'reviewing_optional' || cur.phase === 'review' || cur.phase === 'extracted') {
                  ctrl.confirmCorrectionUnchanged(f, 'Optional field verified unchanged', cur.context);
                }
              } else {
                ctrl.confirmCorrectionUnchanged(f, 'Required value verified unchanged', cur.context);
              }
            }
            break;
          }
          case 'acknowledge': {
            const cur = ctrl.getSnapshot();
            if (cur.context) {
              // Ensure all requested correction fields have resolutions before ack if possible
              if (cur.correctionMeta) {
                for (const f of cur.correctionMeta.request.fields) {
                  if (!cur.correctionMeta.resolutions[f]) {
                    if (f === 'notes') {
                      ctrl.editNotes(`Resolved notes ${step}`, cur.context);
                    } else {
                      ctrl.confirmCorrectionUnchanged(f, `Verified ${f}`, cur.context);
                    }
                  }
                }
              }
              ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, cur.context);
            }
            break;
          }
          case 'finalize': {
            const cur = ctrl.getSnapshot();
            if (cur.context) {
              // Duplicate click stress 20% of the time
              if (rng() < 0.2) {
                await Promise.all([ctrl.finalize(cur.context), ctrl.finalize(cur.context)]);
              } else {
                await ctrl.finalize(cur.context);
              }
              // Adversarial stale verify probe if a correction just committed r2
              if (ctrl.getSnapshot().phase === 'finalized' && ctrl.getSnapshot().correctionMeta) {
                const src = ctrl.getSnapshot().correctionMeta!.sourceVisit;
                const staleRes = repo.verifyVisit({
                  visitId: src.id,
                  revision: src.revision,
                  expectedGeneration: repo.getGeneration(),
                  expectedFingerprint: getVerificationFingerprint(src),
                });
                expect(staleRes.ok).toBe(false);
              }
            }
            break;
          }
          case 'sync': {
            if (snap.settings.simulatedOffline && rng() < 0.5) {
              repo.updatePreferences({ simulatedOffline: false });
            }
            remoteShouldFail = rng() < 0.15;
            if (rng() < 0.25) {
              await Promise.all([runner.run(), runner.run()]);
            } else {
              await runner.run();
            }
            remoteShouldFail = false;
            break;
          }
          case 'deliverCorrections': {
            repo.deliverCorrectionRequests();
            break;
          }
          case 'requestCorrection': {
            if (pendingRemote.length > 0) {
              const target = pick(pendingRemote);
              const fieldsPool: readonly CorrectionField[] = ['bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven', 'notes'];
              const chosen = pick(fieldsPool);
              const second = rng() < 0.3 ? pick(fieldsPool.filter((f) => f !== chosen)) : null;
              const fields: CorrectionField[] = second ? [chosen, second] : [chosen];
              repo.requestCorrection({
                visitId: target.id,
                expectedRevision: target.revision,
                expectedFingerprint: getVerificationFingerprint(target),
                expectedGeneration: repo.getGeneration(),
                requestId: `req-${seed}-${step}`,
                fields,
                reason: `Audit check ${step}`,
              });
            }
            break;
          }
          case 'startCorrection': {
            if (ctrl.getSnapshot().phase === 'finalized') ctrl.closeReceipt();
            const delivered = (repo.getSnapshot()!.correctionRequests ?? []).filter(
              (r) => r.deliveredToLocal && r.status === 'requested',
            );
            if (delivered.length > 0) {
              const req = pick(delivered);
              const visit = repo.getSnapshot()!.savedVisits.find((v) => v.id === req.visitId);
              if (visit) ctrl.startCorrection(visit, req);
            }
            break;
          }
          case 'verify': {
            if (pendingRemote.length > 0) {
              const target = pick(pendingRemote);
              const res = repo.verifyVisit({
                visitId: target.id,
                revision: target.revision,
                expectedGeneration: repo.getGeneration(),
                expectedFingerprint: getVerificationFingerprint(target),
              });
              const hasOpenReq = (repo.getSnapshot()!.correctionRequests ?? []).some(
                (r) => r.visitId === target.id && r.status !== 'resolved_after_sync',
              );
              const localTarget = repo.getSnapshot()!.savedVisits.find((v) => v.id === target.id);
              if (hasOpenReq || localTarget?.revision !== target.revision) {
                expect(res.ok).toBe(false);
              }
            }
            break;
          }
          case 'startFollowUp': {
            if (ctrl.getSnapshot().phase === 'finalized') ctrl.closeReceipt();
            const tasks = selectFollowUpTasks(
              repo.getSnapshot()!.savedVisits,
              repo.getSnapshot()!.correctionRequests ?? [],
              repo.getSnapshot()!.followUpCompletions ?? [],
              today,
            ).filter((t) => t.status !== 'completed');
            if (tasks.length > 0) {
              const task = pick(tasks);
              const ben = repo.getSnapshot()!.beneficiaries.find((b) => b.id === task.beneficiaryId);
              if (ben) {
                ctrl.startFollowUp(ben, {
                  taskId: task.id,
                  sourceVisitId: task.sourceVisitId,
                  sourceRevision: task.sourceRevision,
                  dueDate: task.dueDate,
                });
              }
            }
            break;
          }
          case 'updateVocabulary': {
            const curVocab = repo.getSnapshot()!.vocabulary!;
            const existing = curVocab.scopes['local-demo'] ?? [];
            const idx = existing.length;
            if (idx < 10) {
              const nowIso = clk.clock().toISOString();
              const entry: VocabularyEntry = {
                id: `v-${seed}-${step}`,
                alias: `alias${seed}x${step}`,
                normalizedAlias: `alias${seed}x${step}`,
                target: { kind: 'symptom', code: 'fever' },
                enabled: true,
                createdAt: nowIso,
                updatedAt: nowIso,
              };
              const res = repo.updateVocabulary('local-demo', [...existing, entry], curVocab.version);
              expect(res.ok).toBe(true);
            } else if (existing.length > 0) {
              const res = repo.updateVocabulary('local-demo', existing.slice(0, -1), curVocab.version);
              expect(res.ok).toBe(true);
            }
            break;
          }
          case 'toggleOffline': {
            const curOffline = repo.getSnapshot()!.settings.simulatedOffline;
            repo.updatePreferences({ simulatedOffline: !curOffline });
            break;
          }
          case 'reload': {
            for (const g of tracker.staleGenerations) {
              tracker.staleRepoChecks.push({ repo, staleGen: g });
            }
            tracker.staleGenerations.clear();
            repo = createLocalVisitRepository({ storage, clock: clk.clock });
            ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen });
            runner = makeRunner(repo);
            break;
          }
          case 'reset': {
            const oldGen = repo.getGeneration();
            const oldCtx = ctrl.getSnapshot().context;
            tracker.staleGenerations.add(oldGen);
            if (oldCtx) tracker.staleContexts.push(oldCtx);
            expect(ctrl.reset()).toBe(true);
            tracker.seenRevisions.clear();
            tracker.archivedRevisions.clear();
            expect(repo.getSnapshot()!.savedVisits).toHaveLength(0);
            expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);
            expect(repo.getSnapshot()!.outbox).toHaveLength(0);
            expect(repo.getSnapshot()!.revisionHistory).toHaveLength(0);
            expect(repo.getSnapshot()!.workingDraft).toBeNull();
            break;
          }
        }

        assertAllNineInvariants(repo, ctrl, tracker, today, `seed=${seed} step=${step} op=${op}`);
      }
    }

    expect(totalStepsExecuted).toBe(SEED_COUNT * STEPS_PER_SEED);
  }, 90_000);

  it('preserves all 9 invariants across 40 randomized async mid-flight reset/race seeds', async () => {
    const ASYNC_SEEDS = 40;
    for (let seed = 1; seed <= ASYNC_SEEDS; seed += 1) {
      const rng = mulberry32(seed * 999983 + 7);
      const clk = new AdvancingClock();
      const idGen = makeIdGenerator(`arace-${seed}`);
      const storage = new MockStorage();
      const repo = createLocalVisitRepository({ storage, clock: clk.clock });

      const pendingFull: Array<() => void> = [];
      const parser: VisitParserPort = {
        full: (text, ctx) => new Promise((resolve) => {
          pendingFull.push(() => resolve(parseVisit(text, ctx)));
        }),
        targeted: parseTargetedField,
      };
      const ctrl = createVisitController({ persistence: repo, clock: clk.clock, createId: idGen, parser });
      const simRemote = createSimulatedRemoteAdapter(repo);
      const pendingRemote: Array<() => void> = [];
      const runner = createSyncRunner({
        repository: repo,
        clock: clk.clock,
        remote: {
          upsert: (visit, signal) => new Promise((resolve, reject) => {
            if (signal?.aborted) {
              reject(new Error('Aborted'));
              return;
            }
            pendingRemote.push(() => {
              if (signal?.aborted) {
                reject(new Error('Aborted'));
                return;
              }
              simRemote.upsert(visit, signal).then(resolve, reject);
            });
          }),
        },
      });

      const tracker: FuzzTracker = {
        seenRevisions: new Map(),
        archivedRevisions: new Map(),
        staleGenerations: new Set(),
        staleRepoChecks: [],
        staleContexts: [],
      };
      const today = '2026-11-27';

      const ben = repo.getSnapshot()!.beneficiaries[seed % 8]!;
      expect(ctrl.start(ben)).toBe(true);
      const ctx = ctrl.getSnapshot().context!;
      expect(ctrl.consent('granted', ctx)).toBe(true);

      clk.tick();
      const submitP = ctrl.submitTranscript(VALID_TRANSCRIPTS[seed % VALID_TRANSCRIPTS.length]!, 'typed', ctx);

      if (rng() < 0.5) {
        // Reset while parse is in-flight
        tracker.staleGenerations.add(repo.getGeneration());
        tracker.staleContexts.push(ctx);
        expect(ctrl.reset()).toBe(true);
        tracker.seenRevisions.clear();
        tracker.archivedRevisions.clear();
        while (pendingFull.length > 0) pendingFull.shift()!();
        await submitP;
        expect(ctrl.getSnapshot().phase).toBe('idle');
        assertAllNineInvariants(repo, ctrl, tracker, today, `async-seed=${seed} post-parse-reset`);
        continue;
      }

      while (pendingFull.length > 0) pendingFull.shift()!();
      await submitP;
      if (ctrl.getSnapshot().phase === 'extracted') ctrl.continue(ctx);
      let guard = 0;
      while (ctrl.getSnapshot().phase !== 'review' && guard < 20) {
        guard += 1;
        clk.tick();
        const cur = ctrl.getSnapshot();
        if (cur.phase === 'confirming' && cur.engine?.activePrompt) {
          ctrl.confirm({ ...cur.engine.activePrompt, response: 'हाँ' });
        } else if (cur.phase === 'asking_missing' || cur.phase === 'correcting' || cur.phase === 'manual_field_entry') {
          const active = cur.engine?.activeParseRequest;
          if (active?.kind === 'targeted') {
            const ans = active.origin.field === 'bp'
              ? '120 by 80'
              : active.origin.field === 'monthsPregnant'
                ? '7 mahine'
                : 'ek hafte baad';
            await ctrl.submitCorrection(ans, 'typed', active.origin);
          }
        } else if (cur.phase === 'reviewing_optional') {
          ctrl.continue(ctx);
        } else {
          break;
        }
      }
      clk.tick();
      expect(ctrl.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx)).toBe(true);
      clk.tick();
      await ctrl.finalize(ctx);
      ctrl.closeReceipt();

      const syncP = runner.run();
      await Promise.resolve();
      await Promise.resolve();

      // Reset while remote sync is in-flight
      tracker.staleGenerations.add(repo.getGeneration());
      tracker.staleContexts.push(ctx);
      expect(ctrl.reset()).toBe(true);
      tracker.seenRevisions.clear();
      tracker.archivedRevisions.clear();

      while (pendingRemote.length > 0) pendingRemote.shift()!();
      await syncP;
      expect(repo.getSnapshot()!.savedVisits).toHaveLength(0);
      expect(repo.getSnapshot()!.remoteVisits).toHaveLength(0);
      expect(repo.getSnapshot()!.outbox).toHaveLength(0);
      assertAllNineInvariants(repo, ctrl, tracker, today, `async-seed=${seed} post-sync-reset`);
    }
  });
});
