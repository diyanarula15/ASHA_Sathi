import { describe, expect, it } from 'vitest';
import { parseAssistantCommand } from '../../src/domain/assistant';
import { selectMonthlyClaims } from '../../src/domain/claims';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { processTranscript } from '../../src/domain/process';
import type { CorrectionField, FollowUpDraftLink } from '../../src/domain/types';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import type { VisitSessionContext } from '../../src/features/visit-workflow/contracts';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import { createLocalVisitRepository, STORAGE_KEY } from '../../src/services/persistence/localRepository';
import {
  getVerificationFingerprint, LEGACY_SNAPSHOT_KEYS,
} from '../../src/services/persistence/schema';
import {
  selectDeliveredOpenCorrections, selectRevisionHistory, selectRevisionLinks,
} from '../../src/services/persistence/selectors';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';
import { RemoteVisitConflict } from '../../src/services/sync/remoteAdapter';

const ACK = { identity: true, record: true, optional: true, notes: true };

function createStore() {
  const records = new Map<string, string>();
  let failWrite = false;
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failWrite) throw new DOMException('Quota reached', 'QuotaExceededError');
      records.set(key, value);
    },
  };
  return {
    records,
    storage,
    setFailWrite: (value: boolean) => { failWrite = value; },
  };
}

function createHarness(startTime = fixedClock().getTime()) {
  let nowMs = startTime;
  const store = createStore();
  const clock = () => new Date(nowMs);
  const advance = (ms = 60_000) => { nowMs += ms; };
  let idSeq = 0;
  const createId = () => `id-${++idSeq}`;

  const open = () => {
    const repository = createLocalVisitRepository({ storage: store.storage, clock });
    const controller = createVisitController({ persistence: repository, clock, createId });
    const remote = createSimulatedRemoteAdapter(repository);
    const syncRunner = createSyncRunner({ repository, remote, clock, isOnline: () => true });
    return { repository, controller, remote, syncRunner };
  };

  return { store, clock, advance, open };
}

async function createAndSyncVisit(
  harness: ReturnType<typeof createHarness>,
  beneficiaryId = 'P01',
  transcript = PRIMARY_TRANSCRIPT,
  existingApp?: ReturnType<ReturnType<typeof createHarness>['open']>,
) {
  const app = existingApp ?? harness.open();
  const ben = app.repository.getSnapshot()!.beneficiaries.find((b) => b.id === beneficiaryId)!;
  expect(app.controller.start(ben)).toBe(true);
  const ctx = () => app.controller.getSnapshot().context!;
  if (app.controller.getSnapshot().phase === 'consent_required') {
    expect(app.controller.consent('declined', ctx())).toBe(true);
  }
  await app.controller.submitTranscript(transcript, 'sample', ctx());
  expect(app.controller.continue(ctx())).toBe(true);
  for (let i = 0; i < 3; i += 1) {
    const prompt = app.controller.getSnapshot().engine!.activePrompt!;
    expect(app.controller.confirm({ ...prompt, response: 'हाँ' })).toBe(true);
  }
  if (app.controller.getSnapshot().summary?.optionalClarifications.length) {
    for (const item of app.controller.getSnapshot().summary!.optionalClarifications) {
      expect(app.controller.resolveFinding({
        ...ctx(),
        field: item.field,
        fieldVersion: app.controller.getSnapshot().engine!.visit[item.field].version,
        concept: item.concept,
        resolution: 'absent',
        source: 'typed',
        evidence: 'नहीं है',
      })).toBe(true);
    }
  }
  expect(app.controller.continue(ctx())).toBe(true);
  harness.advance(10_000);
  expect(app.controller.acknowledge(ACK, ctx())).toBe(true);
  harness.advance(10_000);
  await app.controller.finalize(ctx());
  expect(app.controller.getSnapshot().phase).toBe('finalized');
  app.controller.closeReceipt();

  harness.advance(60_000);
  await app.syncRunner.run();
  const visit = app.repository.getSnapshot()!.remoteVisits.find((v) => v.beneficiaryId === beneficiaryId)!;
  return { ...app, visit };
}

function ctxOf(controller: ReturnType<ReturnType<typeof createHarness>['open']>['controller']): VisitSessionContext {
  return controller.getSnapshot().context!;
}

describe('P1-01 ANM-to-ASHA Correction Loop (CR-T01 .. CR-T19)', () => {
  it('CR-T01: validates correction requests (empty reason, empty/unsupported/duplicate fields, unsynced visit)', async () => {
    const h = createHarness();
    const { repository, controller } = h.open();
    const p01 = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
    expect(controller.start(p01)).toBe(true);
    if (controller.getSnapshot().phase === 'consent_required') {
      expect(controller.consent('declined', ctxOf(controller))).toBe(true);
    }
    await controller.submitTranscript(PRIMARY_TRANSCRIPT, 'sample', ctxOf(controller));
    controller.continue(ctxOf(controller));
    for (let i = 0; i < 3; i += 1) {
      controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    controller.continue(ctxOf(controller));
    h.advance(5_000);
    controller.acknowledge(ACK, ctxOf(controller));
    h.advance(5_000);
    repository.updatePreferences({ simulatedOffline: true });
    await controller.finalize(ctxOf(controller));
    controller.closeReceipt();

    const unsynced = repository.getSnapshot()!.savedVisits[0]!;
    expect(repository.requestCorrection({
      visitId: unsynced.id,
      expectedRevision: unsynced.revision,
      expectedFingerprint: getVerificationFingerprint(unsynced),
      expectedGeneration: repository.getGeneration(),
      requestId: 'req-unsynced',
      fields: ['bp'],
      reason: 'Check BP',
    })).toEqual({ ok: false, code: 'VISIT_NOT_SYNCED' });

    repository.updatePreferences({ simulatedOffline: false });
    h.advance(10_000);
    await createSyncRunner({ repository, clock: h.clock }).run();
    const synced = repository.getSnapshot()!.remoteVisits[0]!;
    const fp = getVerificationFingerprint(synced);
    const gen = repository.getGeneration();

    expect(repository.requestCorrection({
      visitId: synced.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-1', fields: ['bp'], reason: '   ',
    })).toEqual({ ok: false, code: 'INVALID_CORRECTION_REQUEST' });

    expect(repository.requestCorrection({
      visitId: synced.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-2', fields: [], reason: 'Missing field',
    })).toEqual({ ok: false, code: 'INVALID_CORRECTION_REQUEST' });

    expect(repository.requestCorrection({
      visitId: synced.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-3', fields: ['visitDate' as CorrectionField], reason: 'Unsupported date edit',
    })).toEqual({ ok: false, code: 'INVALID_CORRECTION_REQUEST' });

    expect(repository.requestCorrection({
      visitId: synced.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-4', fields: ['bp', 'bp'], reason: 'Duplicate fields',
    })).toEqual({ ok: false, code: 'INVALID_CORRECTION_REQUEST' });
  });

  it('CR-T02 & CR-T03: duplicate retry is idempotent, second open request & verify are blocked, verified visit cannot be reopened', async () => {
    const h = createHarness();
    const app = h.open();
    const { repository, visit } = await createAndSyncVisit(h, 'P01', PRIMARY_TRANSCRIPT, app);
    const fp = getVerificationFingerprint(visit);
    const gen = repository.getGeneration();
    h.advance(10_000);

    const first = repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-p01-r1', fields: ['bp', 'notes'], reason: 'Verify borderline BP',
    });
    expect(first).toMatchObject({ ok: true, duplicate: false });

    const duplicate = repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-p01-r1', fields: ['notes', 'bp'], reason: 'Verify borderline BP',
    });
    expect(duplicate).toMatchObject({ ok: true, duplicate: true });
    expect(repository.getSnapshot()!.correctionRequests).toHaveLength(1);

    expect(repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: fp, expectedGeneration: gen,
      requestId: 'req-different', fields: ['bp'], reason: 'Another request',
    })).toEqual({ ok: false, code: 'CORRECTION_ALREADY_OPEN' });

    expect(repository.verifyVisit({
      visitId: visit.id, revision: 1, expectedGeneration: gen, expectedFingerprint: fp,
    })).toEqual({ ok: false, code: 'CORRECTION_OPEN' });

    // Verified visit (P02) blocks correction requests (CR-T03 / CR-T15)
    h.advance(60_000);
    const { visit: p02Visit } = await createAndSyncVisit(h, 'P02', NORMAL_TRANSCRIPT, app);
    h.advance(10_000);
    expect(repository.verifyVisit({
      visitId: p02Visit.id, revision: 1, expectedGeneration: repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(p02Visit),
    })).toMatchObject({ ok: true });

    expect(repository.requestCorrection({
      visitId: p02Visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(p02Visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-p02', fields: ['notes'], reason: 'Too late',
    })).toEqual({ ok: false, code: 'VISIT_ALREADY_VERIFIED' });
  });

  it('CR-T04: isolates two beneficiaries with the same name (P01 Sunita/Ramesh vs P05 Sunita/Mahesh)', async () => {
    const h = createHarness();
    const app = h.open();
    const { visit: p01Visit } = await createAndSyncVisit(h, 'P01', PRIMARY_TRANSCRIPT, app);
    h.advance(60_000);
    const { repository, controller, visit: p05Visit } = await createAndSyncVisit(h, 'P05', NORMAL_TRANSCRIPT, app);
    h.advance(10_000);

    const reqRes = repository.requestCorrection({
      visitId: p01Visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(p01Visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-sunita-1', fields: ['bp'], reason: 'Recheck P01 BP',
    });
    if (!reqRes.ok) throw new Error('Request failed');

    // Mismatched visit/request rejected
    expect(controller.startCorrection(p05Visit, reqRes.request, 'declined')).toBe(false);
    expect(controller.getSnapshot().phase).toBe('idle');

    expect(controller.startCorrection(p01Visit, reqRes.request, 'declined')).toBe(true);
    expect(controller.getSnapshot().beneficiary?.id).toBe('P01');
    expect(controller.getSnapshot().beneficiary?.husbandName).toBe('रमेश');
    expect(controller.getSnapshot().engine?.visit.beneficiaryId).toBe('P01');
    expect(repository.getSnapshot()!.savedVisits.find((v) => v.id === p05Visit.id)).toEqual(p05Visit);
  });

  it('CR-T05: draft conflict guard prevents opening correction over an active normal draft and vice versa', async () => {
    const h = createHarness();
    const { repository, controller, visit: p01Visit } = await createAndSyncVisit(h, 'P01');
    h.advance(10_000);
    const reqRes = repository.requestCorrection({
      visitId: p01Visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(p01Visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-conflict', fields: ['bp'], reason: 'Recheck',
    });
    if (!reqRes.ok) throw new Error('Expected request');

    const p05 = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P05')!;
    expect(controller.start(p05, 'declined')).toBe(true);
    expect(controller.startCorrection(p01Visit, reqRes.request, 'declined')).toBe(false);
    expect(controller.getSnapshot().beneficiary?.id).toBe('P05');
    expect(controller.getSnapshot().correctionMeta).toBeNull();

    controller.discard();
    expect(controller.startCorrection(p01Visit, reqRes.request, 'declined')).toBe(true);
    expect(controller.start(p05, 'declined')).toBe(false);
    expect(controller.getSnapshot().engine?.visit.id).toBe(p01Visit.id);
    expect(controller.getSnapshot().engine?.visit.revision).toBe(2);
  });

  it('CR-T06 & CR-T07: editing BP requires read-back confirmation; unchanged or missing/invalid requested fields block commit', async () => {
    const h = createHarness();
    const { repository, controller, visit } = await createAndSyncVisit(h, 'P01');
    h.advance(10_000);
    const reqRes = repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-t06', fields: ['bp', 'notes'], reason: 'Confirm BP and notes',
    });
    if (!reqRes.ok) throw new Error('Expected request');

    expect(controller.startCorrection(visit, reqRes.request, 'declined')).toBe(true);
    expect(controller.getSnapshot().phase).toBe('extracted');
    // Non-requested fields stay confirmed with carried-forward receipts; requested bp needs confirmation
    const initEngine = controller.getSnapshot().engine!;
    expect(initEngine.visit.bp.state).toBe('needs_confirmation');
    expect(initEngine.visit.monthsPregnant.state).toBe('confirmed');
    expect(initEngine.visit.followUpDate.state).toBe('confirmed');
    expect(initEngine.confirmationReceipts.monthsPregnant).toBeDefined();
    expect(initEngine.confirmationReceipts.followUpDate).toBeDefined();

    // Edit BP to invalid value -> blocked
    expect(controller.editField('bp', ctxOf(controller))).toBe(true);
    const badOrigin = controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof controller.submitCorrection>[2];
    await controller.submitCorrection('999/999', 'keypad', badOrigin);
    expect(controller.getSnapshot().error).toBe('INVALID_CORRECTION');

    // Edit BP to valid 120/80 -> requires explicit confirm
    const validOrigin = controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof controller.submitCorrection>[2];
    await controller.submitCorrection('120/80', 'keypad', validOrigin);
    expect(controller.getSnapshot().phase).toBe('confirming');
    expect(controller.getSnapshot().engine!.visit.bp.state).toBe('needs_confirmation');
    expect(controller.getSnapshot().correctionMeta?.resolutions.bp).toBeUndefined();

    // Cannot confirm changed BP as unchanged
    expect(controller.confirmCorrectionUnchanged('bp', 'Same reading', ctxOf(controller))).toBe(false);
    // Confirm BP via read-back
    expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    expect(controller.getSnapshot().correctionMeta?.resolutions.bp).toMatchObject({ field: 'bp', kind: 'edited' });

    // Reach FinalReview with notes still unresolved
    expect(controller.getSnapshot().phase).toBe('reviewing_optional');
    expect(controller.continue(ctxOf(controller))).toBe(true);
    expect(controller.getSnapshot().phase).toBe('review');
    expect(controller.acknowledge(ACK, ctxOf(controller))).toBe(true);
    await controller.finalize(ctxOf(controller));
    expect(controller.getSnapshot().error).toBe('FINALIZATION_BLOCKED');
    expect(repository.getSnapshot()!.savedVisits[0]!.revision).toBe(1);

    // Empty unchanged explanation rejected
    expect(controller.confirmCorrectionUnchanged('notes', '   ', ctxOf(controller))).toBe(false);
    // Confirm notes unchanged with explanation
    h.advance(5_000);
    expect(controller.confirmCorrectionUnchanged('notes', 'Notes verified with family', ctxOf(controller))).toBe(true);
    expect(controller.getSnapshot().correctionMeta?.resolutions.notes).toMatchObject({
      field: 'notes', kind: 'confirmed_unchanged', explanation: 'Notes verified with family',
    });

    // Fresh ack required after resolution update; now finalize succeeds
    h.advance(5_000);
    expect(controller.acknowledge(ACK, ctxOf(controller))).toBe(true);
    h.advance(5_000);
    await controller.finalize(ctxOf(controller));
    expect(controller.getSnapshot().phase).toBe('finalized');
    expect(repository.getSnapshot()!.savedVisits[0]!.revision).toBe(2);
    expect(repository.getSnapshot()!.savedVisits[0]!.bp.value).toEqual({ systolic: 120, diastolic: 80 });
  });

  it('CR-T07b: supports optional finding resolution (edited vs kept_unknown) in correction loop', async () => {
    const h = createHarness();
    const transcriptNoMedicine = 'Saat mahine, BP 120 by 80, pairon mein halki soojan, ek hafte baad follow-up.';
    const { repository, controller, visit } = await createAndSyncVisit(h, 'P01', transcriptNoMedicine);
    h.advance(10_000);
    const reqRes = repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-opt', fields: ['symptoms', 'medicinesGiven'],
      reason: 'Clarify symptoms and medicines',
    });
    if (!reqRes.ok) throw new Error('Expected request');

    expect(controller.startCorrection(visit, reqRes.request, 'declined')).toBe(true);
    expect(controller.continue(ctxOf(controller))).toBe(true);
    expect(controller.getSnapshot().phase).toBe('reviewing_optional');

    // Edit symptoms via targeted correction
    expect(controller.editField('symptoms', ctxOf(controller))).toBe(true);
    const symOrigin = controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof controller.submitCorrection>[2];
    await controller.submitCorrection('सिर दर्द है', 'typed', symOrigin);
    expect(controller.getSnapshot().correctionMeta?.resolutions.symptoms?.kind).toBe('edited');

    // Edit medicinesGiven with ambiguous phrase then resolveFinding as 'unresolved' -> kept_unknown
    expect(controller.editField('medicinesGiven', ctxOf(controller))).toBe(true);
    const medOrigin = controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof controller.submitCorrection>[2];
    await controller.submitCorrection('शायद IFA दी गई', 'typed', medOrigin);
    expect(controller.getSnapshot().summary?.optionalClarifications).toHaveLength(1);
    const item = controller.getSnapshot().summary!.optionalClarifications[0]!;
    expect(controller.resolveFinding({
      ...ctxOf(controller),
      field: item.field,
      fieldVersion: controller.getSnapshot().engine!.visit[item.field].version,
      concept: item.concept,
      resolution: 'unresolved',
      source: 'typed',
      evidence: 'पता नहीं',
    })).toBe(true);
    expect(controller.getSnapshot().correctionMeta?.resolutions.medicinesGiven?.kind).toBe('kept_unknown');

    expect(controller.continue(ctxOf(controller))).toBe(true);
    h.advance(5_000);
    expect(controller.acknowledge(ACK, ctxOf(controller))).toBe(true);
    h.advance(5_000);
    await controller.finalize(ctxOf(controller));
    expect(controller.getSnapshot().phase).toBe('finalized');
    expect(repository.getSnapshot()!.savedVisits[0]!.revision).toBe(2);
  });

  it('CR-T08: reload restores correction draft (requiring fresh session confirmation for requested/edited fields), and discard keeps r1 + open request', async () => {
    const h = createHarness();
    const { repository, controller, visit } = await createAndSyncVisit(h, 'P01');
    h.advance(10_000);
    const reqRes = repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-reload', fields: ['bp', 'notes'], reason: 'Check BP & notes',
    });
    if (!reqRes.ok) throw new Error('Expected request');

    expect(controller.startCorrection(visit, reqRes.request, 'declined')).toBe(true);
    expect(controller.editField('bp', ctxOf(controller))).toBe(true);
    const origin = controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof controller.submitCorrection>[2];
    await controller.submitCorrection('120/80', 'keypad', origin);
    expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    expect(controller.confirmCorrectionUnchanged('notes', 'Notes verified before reload', ctxOf(controller))).toBe(true);

    // Reload into fresh controller instance
    h.advance(10_000);
    const reloaded = h.open();
    const snap = reloaded.controller.getSnapshot();
    expect(snap.phase).toBe('extracted');
    expect(snap.correctionMeta?.request.id).toBe('req-reload');
    expect(snap.correctionMeta?.resolutions.notes?.kind).toBe('confirmed_unchanged');
    // Edited/requested bp requires fresh session confirmation on reload while non-requested carried-forward fields stay confirmed
    expect(snap.engine!.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(snap.engine!.visit.bp.state).toBe('needs_confirmation');
    expect(snap.engine!.visit.monthsPregnant.state).toBe('confirmed');
    expect(snap.engine!.visit.followUpDate.state).toBe('confirmed');

    // Original saved visit r1 and open request remain untouched during reload
    expect(reloaded.repository.getSnapshot()!.savedVisits[0]!.revision).toBe(1);
    expect(reloaded.repository.getSnapshot()!.correctionRequests![0]!.status).toBe('requested');

    // Discard cancels correction draft while retaining r1 and the open CorrectionRequest
    expect(reloaded.controller.discard()).toBe(true);
    expect(reloaded.controller.getSnapshot().phase).toBe('idle');
    expect(reloaded.controller.getSnapshot().correctionMeta).toBeNull();
    expect(reloaded.repository.getSnapshot()!.workingDraft).toBeNull();
    expect(reloaded.repository.getSnapshot()!.savedVisits[0]!.revision).toBe(1);
    expect(reloaded.repository.getSnapshot()!.correctionRequests![0]!.status).toBe('requested');
    expect(reloaded.controller.startCorrection(visit, reqRes.request, 'declined')).toBe(true);
  });

  it('CR-T09 & CR-T10 & CR-T11 & CR-T12 & CR-T13: offline r2 commit, quota atomicity, idempotent sync, stale r1 block, and single claim credit', async () => {
    const h = createHarness();
    const { repository, visit: r1 } = await createAndSyncVisit(h, 'P01');
    h.advance(10_000);
    const reqRes = repository.requestCorrection({
      visitId: r1.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(r1),
      expectedGeneration: repository.getGeneration(), requestId: 'req-e2e', fields: ['bp'], reason: 'Lower BP check',
    });
    if (!reqRes.ok) throw new Error('Expected request');

    // Go offline after request is delivered
    repository.updatePreferences({ simulatedOffline: true });
    const offlineApp = h.open();
    expect(offlineApp.controller.startCorrection(r1, reqRes.request, 'declined')).toBe(true);
    expect(offlineApp.controller.editField('bp', ctxOf(offlineApp.controller))).toBe(true);
    const origin = offlineApp.controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof offlineApp.controller.submitCorrection>[2];
    await offlineApp.controller.submitCorrection('118/76', 'keypad', origin);
    expect(offlineApp.controller.confirm({ ...offlineApp.controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    expect(offlineApp.controller.continue(ctxOf(offlineApp.controller))).toBe(true);
    h.advance(5_000);
    expect(offlineApp.controller.acknowledge(ACK, ctxOf(offlineApp.controller))).toBe(true);
    h.advance(5_000);

    // CR-T10: storage failure atomicity
    const beforeFailRaw = h.store.records.get(STORAGE_KEY);
    h.store.setFailWrite(true);
    await offlineApp.controller.finalize(ctxOf(offlineApp.controller));
    expect(offlineApp.controller.getSnapshot().phase).toBe('review');
    expect(offlineApp.controller.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(h.store.records.get(STORAGE_KEY)).toBe(beforeFailRaw);
    expect(offlineApp.repository.getSnapshot()!.savedVisits[0]!.revision).toBe(1);

    // Retry after storage recovers
    h.store.setFailWrite(false);
    h.advance(5_000);
    await offlineApp.controller.finalize(ctxOf(offlineApp.controller));
    expect(offlineApp.controller.getSnapshot().phase).toBe('finalized');

    // CR-T09: local r2 queued, remote r1 still untouched & verify blocked
    const afterCommit = offlineApp.repository.getSnapshot()!;
    expect(afterCommit.savedVisits[0]!.revision).toBe(2);
    expect(afterCommit.savedVisits[0]!.syncStatus).toBe('queued');
    expect(afterCommit.remoteVisits[0]!.revision).toBe(1);
    expect(afterCommit.outbox).toEqual([{ visitId: r1.id, revision: 2, attempts: 0, lastError: null }]);
    expect(afterCommit.correctionRequests![0]!.status).toBe('resubmitted_locally');
    expect(afterCommit.correctionRequests![0]!.replacementRevision).toBe(2);
    expect(selectRevisionHistory(afterCommit, r1.id).map((v) => v.revision)).toEqual([1]);
    expect(selectRevisionLinks(afterCommit, r1.id)).toHaveLength(1);

    expect(offlineApp.repository.verifyVisit({
      visitId: r1.id, revision: 1, expectedGeneration: offlineApp.repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r1),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    // CR-T11: sync r2 twice idempotent + late r1 & conflicting r2 rejected
    offlineApp.repository.updatePreferences({ simulatedOffline: false });
    h.advance(30_000);
    await offlineApp.syncRunner.run();
    const afterFirstSync = offlineApp.repository.getSnapshot()!;
    expect(afterFirstSync.remoteVisits[0]!.revision).toBe(2);
    expect(afterFirstSync.remoteVisits[0]!.bp.value).toEqual({ systolic: 118, diastolic: 76 });
    expect(afterFirstSync.correctionRequests![0]!.status).toBe('resolved_after_sync');
    expect(afterFirstSync.outbox).toEqual([]);

    await offlineApp.syncRunner.run();
    expect(offlineApp.repository.getSnapshot()).toBe(afterFirstSync);

    const r2 = afterFirstSync.remoteVisits[0]!;
    await expect(offlineApp.remote.upsert(r2)).resolves.toEqual({ visitId: r2.id, revision: 2 });
    await expect(offlineApp.remote.upsert(r1)).rejects.toThrow(RemoteVisitConflict);
    await expect(offlineApp.remote.upsert({ ...r2, notes: 'tampered' })).rejects.toThrow(RemoteVisitConflict);

    // CR-T12: stale r1 verify rejected
    expect(offlineApp.repository.verifyVisit({
      visitId: r1.id, revision: 1, expectedGeneration: offlineApp.repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r1),
    })).toEqual({ ok: false, code: 'RECORD_MISMATCH' });

    // CR-T13: verify r2 -> claimReady 1 (not 2)
    h.advance(10_000);
    const verifiedR2 = offlineApp.repository.verifyVisit({
      visitId: r2.id, revision: 2, expectedGeneration: offlineApp.repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r2),
    });
    expect(verifiedR2).toMatchObject({ ok: true, visit: { revision: 2, verificationStatus: 'verified', verifiedRevision: 2 } });
    expect(selectMonthlyClaims(offlineApp.repository.getSnapshot()!.savedVisits, '2026-11').totals).toMatchObject({
      recorded: 1, verified: 1, claimReady: 1,
    });
  });

  it('CR-T14 & CR-T15: supports second correction r2 -> r3 and locks verified r3 permanently', async () => {
    const h = createHarness();
    const { repository, visit: r1 } = await createAndSyncVisit(h, 'P01');
    h.advance(10_000);
    const req1 = repository.requestCorrection({
      visitId: r1.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(r1),
      expectedGeneration: repository.getGeneration(), requestId: 'req-1', fields: ['bp'], reason: 'Check BP',
    });
    if (!req1.ok) throw new Error('req1 failed');

    const app1 = h.open();
    app1.controller.startCorrection(r1, req1.request, 'declined');
    app1.controller.editField('bp', ctxOf(app1.controller));
    const orig1 = app1.controller.getSnapshot().engine!.activeParseRequest!.origin as Parameters<typeof app1.controller.submitCorrection>[2];
    await app1.controller.submitCorrection('122/82', 'keypad', orig1);
    app1.controller.confirm({ ...app1.controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    app1.controller.continue(ctxOf(app1.controller));
    h.advance(5_000);
    app1.controller.acknowledge(ACK, ctxOf(app1.controller));
    h.advance(5_000);
    await app1.controller.finalize(ctxOf(app1.controller));
    app1.controller.closeReceipt();
    h.advance(10_000);
    await app1.syncRunner.run();

    const r2 = app1.repository.getSnapshot()!.remoteVisits[0]!;
    expect(r2.revision).toBe(2);
    h.advance(10_000);
    const req2 = app1.repository.requestCorrection({
      visitId: r2.id, expectedRevision: 2, expectedFingerprint: getVerificationFingerprint(r2),
      expectedGeneration: app1.repository.getGeneration(), requestId: 'req-2', fields: ['notes'], reason: 'Clarify advice',
    });
    if (!req2.ok) throw new Error('req2 failed');

    const app2 = h.open();
    expect(app2.controller.startCorrection(r2, req2.request, 'declined')).toBe(true);
    expect(app2.controller.continue(ctxOf(app2.controller))).toBe(true);
    expect(app2.controller.editNotes('Counselled on low salt diet', ctxOf(app2.controller))).toBe(true);
    expect(app2.controller.continue(ctxOf(app2.controller))).toBe(true);
    h.advance(5_000);
    expect(app2.controller.acknowledge(ACK, ctxOf(app2.controller))).toBe(true);
    h.advance(5_000);
    await app2.controller.finalize(ctxOf(app2.controller));
    app2.controller.closeReceipt();
    h.advance(10_000);
    await app2.syncRunner.run();

    const r3 = app2.repository.getSnapshot()!.remoteVisits[0]!;
    expect(r3.revision).toBe(3);
    expect(selectRevisionHistory(app2.repository.getSnapshot()!, r3.id).map((v) => v.revision)).toEqual([1, 2]);
    expect(selectRevisionLinks(app2.repository.getSnapshot()!, r3.id).map((l) => [l.previousRevision, l.revision])).toEqual([[1, 2], [2, 3]]);

    h.advance(10_000);
    expect(app2.repository.verifyVisit({
      visitId: r3.id, revision: 3, expectedGeneration: app2.repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(r3),
    })).toMatchObject({ ok: true, visit: { revision: 3, verificationStatus: 'verified' } });
    expect(selectMonthlyClaims(app2.repository.getSnapshot()!.savedVisits, '2026-11').totals).toMatchObject({
      recorded: 1, claimReady: 1,
    });
    // CR-T15: verified r3 cannot be reopened
    expect(app2.repository.requestCorrection({
      visitId: r3.id, expectedRevision: 3, expectedFingerprint: getVerificationFingerprint(r3),
      expectedGeneration: app2.repository.getGeneration(), requestId: 'req-3', fields: ['notes'], reason: 'Late edit',
    })).toEqual({ ok: false, code: 'VISIT_ALREADY_VERIFIED' });
  });

  it('CR-T16: cross-month correction preserves original visitDate and ancStage', async () => {
    const h = createHarness(Date.parse('2026-11-27T04:30:00.000Z'));
    const { repository, visit: r1 } = await createAndSyncVisit(h, 'P01');
    expect(r1.visitDate).toBe('2026-11-27');
    expect(r1.ancStage).toBe(3);

    // Advance calendar to December 2026
    const decMs = Date.parse('2026-12-05T10:00:00.000Z') - h.clock().getTime();
    h.advance(decMs);

    const reqRes = repository.requestCorrection({
      visitId: r1.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(r1),
      expectedGeneration: repository.getGeneration(), requestId: 'req-cross-month', fields: ['notes'], reason: 'Add December clarification',
    });
    if (!reqRes.ok) throw new Error('Expected request');

    const app = h.open();
    expect(app.controller.startCorrection(r1, reqRes.request, 'declined')).toBe(true);
    expect(app.controller.continue(ctxOf(app.controller))).toBe(true);
    expect(app.controller.editNotes('Verified December clarification for November visit', ctxOf(app.controller))).toBe(true);
    expect(app.controller.continue(ctxOf(app.controller))).toBe(true);
    h.advance(5_000);
    expect(app.controller.acknowledge(ACK, ctxOf(app.controller))).toBe(true);
    h.advance(5_000);
    await app.controller.finalize(ctxOf(app.controller));

    const r2 = app.repository.getSnapshot()!.savedVisits[0]!;
    expect(r2.revision).toBe(2);
    expect(r2.visitDate).toBe('2026-11-27');
    expect(r2.ancStage).toBe(3);
    expect(selectMonthlyClaims(app.repository.getSnapshot()!.savedVisits, '2026-11').totals.recorded).toBe(1);
    expect(selectMonthlyClaims(app.repository.getSnapshot()!.savedVisits, '2026-12').totals.recorded).toBe(0);
  });

  it('CR-T17: offline undelivered correction stays hidden from ASHA until sync delivers it', async () => {
    const h = createHarness();
    const { repository, controller, visit } = await createAndSyncVisit(h, 'P01');
    h.advance(10_000);

    repository.updatePreferences({ simulatedOffline: true });
    const reqRes = repository.requestCorrection({
      visitId: visit.id, expectedRevision: 1, expectedFingerprint: getVerificationFingerprint(visit),
      expectedGeneration: repository.getGeneration(), requestId: 'req-offline', fields: ['bp'], reason: 'Offline request',
    });
    if (!reqRes.ok) throw new Error('Expected request');
    expect(reqRes.request.deliveredToLocal).toBe(false);
    expect(selectDeliveredOpenCorrections(repository.getSnapshot()!)).toHaveLength(0);
    expect(controller.startCorrection(visit, reqRes.request, 'declined')).toBe(false);

    // Online sync delivers correction requests even when outbox is empty
    repository.updatePreferences({ simulatedOffline: false });
    h.advance(10_000);
    await createSyncRunner({ repository, clock: h.clock }).run();

    const delivered = selectDeliveredOpenCorrections(repository.getSnapshot()!);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.deliveredToLocal).toBe(true);
    expect(controller.startCorrection(visit, delivered[0]!, 'declined')).toBe(true);
  });

  it('CR-T18: upgrades legacy 8-key snapshots safely and preserves readable data when upgrade write fails', async () => {
    const store = createStore();
    const repo0 = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    const p01 = repo0.getSnapshot()!.beneficiaries[0]!;
    const draft = createWorkingDraft(p01, { clock: fixedClock, createId: () => 'legacy-visit' });
    let state = processTranscript(initializeEngine(draft, 's-1'), NORMAL_TRANSCRIPT, 'sample').state;
    for (const f of REQUIRED_FIELD_ORDER) {
      state = beginConfirmation(state, f);
      state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, fixedClock).state;
    }
    state = acknowledgeFinalReview(state, ACK, fixedClock);
    const fin = validateForFinalization(state);
    if (!fin.ok) throw new Error('Expected valid candidate');
    repo0.saveDraft({
      visit: state.visit, transcriptInput: NORMAL_TRANSCRIPT, submittedTranscript: NORMAL_TRANSCRIPT,
      inputMode: 'sample', step: 'review', updatedAt: fixedClock().toISOString(),
    });
    await repo0.accept(fin.candidate);

    const canonical = repo0.getSnapshot()!;
    const legacySnapshot = Object.fromEntries(
      LEGACY_SNAPSHOT_KEYS.map((key) => [key, canonical[key]]),
    );
    store.records.set(STORAGE_KEY, JSON.stringify(legacySnapshot));

    // Case 1: failed write during upgrade keeps readable snapshot + reports error
    store.setFailWrite(true);
    const failedUpgrade = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    expect(failedUpgrade.getRecoveryError()).toBe('STORAGE_WRITE_FAILED');
    expect(failedUpgrade.getSnapshot()?.savedVisits.map((v) => v.id)).toEqual(['legacy-visit']);
    expect(failedUpgrade.getSnapshot()?.correctionRequests).toEqual([]);

    // Case 2: normal upgrade succeeds and persists canonical schema
    store.setFailWrite(false);
    const upgraded = createLocalVisitRepository({ storage: store.storage, clock: fixedClock });
    expect(upgraded.getRecoveryError()).toBeNull();
    expect(upgraded.getSnapshot()).toMatchObject({
      savedVisits: [{ id: 'legacy-visit' }],
      revisionHistory: [],
      revisionLinks: [],
      correctionRequests: [],
      followUpCompletions: [],
    });
  });

  it('CR-T19: follow-up link staleness recovery restores followUpTask on reload and clears stale link cleanly', async () => {
    const h = createHarness();
    const { repository, visit: sourceVisit } = await createAndSyncVisit(h, 'P01');
    const task: FollowUpDraftLink = {
      taskId: `followup:${sourceVisit.id}`,
      sourceVisitId: sourceVisit.id,
      sourceRevision: sourceVisit.revision,
      dueDate: sourceVisit.followUpDate.value!,
    };

    const app = h.open();
    const p01 = repository.getSnapshot()!.beneficiaries.find((b) => b.id === 'P01')!;
    expect(app.controller.startFollowUp(p01, task, 'declined')).toBe(true);
    expect(app.controller.getSnapshot().followUpTask).toEqual(task);

    // Reload restores followUpTask
    const reloaded = h.open();
    expect(reloaded.controller.getSnapshot().followUpTask).toEqual(task);

    // Complete follow-up externally via another visit/transaction so the link becomes stale/completed
    const compRes = reloaded.repository.transaction((snap) => ({
      ...snap,
      followUpCompletions: [
        ...(snap.followUpCompletions ?? []),
        {
          taskId: task.taskId,
          sourceVisitId: sourceVisit.id,
          sourceRevisionAtCompletion: sourceVisit.revision,
          dueDateAtCompletion: task.dueDate,
          completedByVisitId: sourceVisit.id === 'x' ? 'y' : 'other-visit-id',
          completedAt: h.clock().toISOString(),
        },
      ],
    }));
    // Note: transaction blocks followUpCompletions changes via onlySyncChanges; test stale sourceRevision instead!
    expect(compRes.ok).toBe(false);

    // Simulate stale sourceRevision on task (e.g. task started against stale r1 after source visit moved to r2)
    reloaded.controller.discard();
    const staleTask: FollowUpDraftLink = { ...task, sourceRevision: 99 };
    expect(reloaded.controller.startFollowUp(p01, staleTask, 'declined')).toBe(true);
    await reloaded.controller.submitTranscript(NORMAL_TRANSCRIPT, 'sample', ctxOf(reloaded.controller));
    reloaded.controller.continue(ctxOf(reloaded.controller));
    for (let i = 0; i < 3; i += 1) {
      reloaded.controller.confirm({ ...reloaded.controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' });
    }
    reloaded.controller.continue(ctxOf(reloaded.controller));
    h.advance(5_000);
    reloaded.controller.acknowledge(ACK, ctxOf(reloaded.controller));
    h.advance(5_000);
    await reloaded.controller.finalize(ctxOf(reloaded.controller));

    expect(reloaded.controller.getSnapshot().phase).toBe('review');
    expect(reloaded.controller.getSnapshot().error).toBe('REPOSITORY_FAILED');
    expect(reloaded.controller.getSnapshot().staleFollowUpRecovery).toBe(true);
    expect(reloaded.repository.getSnapshot()!.savedVisits).toHaveLength(1);

    // Clear follow-up link and save as regular visit
    expect(reloaded.controller.clearFollowUpLink(ctxOf(reloaded.controller))).toBe(true);
    expect(reloaded.controller.getSnapshot().followUpTask).toBeNull();
    expect(reloaded.controller.getSnapshot().staleFollowUpRecovery).toBe(false);
    h.advance(5_000);
    await reloaded.controller.finalize(ctxOf(reloaded.controller));
    expect(reloaded.controller.getSnapshot().phase).toBe('finalized');
    expect(reloaded.repository.getSnapshot()!.savedVisits).toHaveLength(2);
  });

  it('CR-T20: parses Hindi STT inflection variant कौन सी रिकॉर्ड ठीक करने हैं as correction_tasks', () => {
    expect(parseAssistantCommand('कौन सी रिकॉर्ड ठीक करने हैं')).toEqual({
      kind: 'intent',
      intent: { kind: 'correction_tasks' },
    });
    expect(parseAssistantCommand('कौन सी रिकॉर्ड ठीक करें')).toEqual({
      kind: 'intent',
      intent: { kind: 'correction_tasks' },
    });
    expect(parseAssistantCommand('कौन सी रिकॉर्ड ठीक नहीं करने हैं')).toEqual({
      kind: 'unknown',
      reason: 'negated',
    });
  });
});
