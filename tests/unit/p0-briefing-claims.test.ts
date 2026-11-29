import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { formatClaimBlockers, selectClaimReadiness } from '../../src/domain/claims';
import { dateInTimeZone } from '../../src/domain/clock';
import {
  formatDailyBriefing,
  selectDailyBriefing,
  selectDueListSummary,
} from '../../src/domain/dailyBriefing';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import { numberToHindiWords } from '../../src/domain/language/numberToWords';
import { prepareRecordFinalization } from '../../src/domain/process';
import type { AncStage, Field, Visit } from '../../src/domain/types';
import { createVisitController } from '../../src/features/visit-workflow/controller';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { NORMAL_TRANSCRIPT, PRIMARY_TRANSCRIPT } from '../../src/fixtures/transcripts';
import type { PersistedSnapshot } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';

function confirmedField<T>(value: T, evidence: string): Field<T> {
  return {
    value,
    state: 'confirmed',
    source: 'typed',
    evidence: [evidence],
    version: 1,
    confirmedVersion: 1,
    confirmedAt: fixedClock().toISOString(),
  };
}

function makeSavedVisit({
  id,
  beneficiaryId = 'P01',
  stage,
  instant,
  visitDate,
  syncStatus = 'queued',
  verified = false,
}: {
  id: string;
  beneficiaryId?: string;
  stage?: AncStage;
  instant?: string;
  visitDate?: string;
  syncStatus?: Visit['syncStatus'];
  verified?: boolean;
}): Visit {
  const beneficiary = createBeneficiaries(fixedClock).find((item) => item.id === beneficiaryId)!;
  const targetClock = () => new Date(instant ?? `${visitDate ?? '2026-11-27'}T04:30:00.000Z`);
  const draft = {
    ...createWorkingDraft(beneficiary, { clock: targetClock, createId: () => id }),
    ...(stage !== undefined ? { ancStage: stage } : {}),
    ...(visitDate !== undefined ? { visitDate } : {}),
  };
  let state = initializeEngine(
    {
      ...draft,
      bp: confirmedField({ systolic: 120, diastolic: 80 }, 'BP 120 by 80'),
      monthsPregnant: confirmedField(7, 'Saat mahine'),
      followUpDate: confirmedField(addCalendarDays(draft.visitDate, 7)!, 'Ek hafte baad'),
    },
    `sess-${id}`,
  );
  for (const name of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, name);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, targetClock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, targetClock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error(`Invalid fixture visit ${id}`);

  const baseMs = targetClock().getTime();
  return {
    ...result.candidate.visit,
    status: 'saved',
    savedAt: new Date(baseMs + 60_000).toISOString(),
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(baseMs + 120_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(baseMs + 180_000).toISOString() : null,
    verifiedRevision: verified ? 1 : null,
  };
}

function makeSnapshot(savedVisits: Visit[]): PersistedSnapshot {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(fixedClock),
    workingDraft: null,
    savedVisits,
    outbox: [],
    remoteVisits: savedVisits.filter((visit) => visit.syncStatus === 'synced'),
    consent: 'unknown',
    settings: { simulatedOffline: false },
  };
}

function setupRepo(initialInstant = '2026-11-27T04:30:00.000Z') {
  let now = Date.parse(initialInstant);
  const clock = () => new Date(now);
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
  const repository = createLocalVisitRepository({ storage, clock });
  const controller = createVisitController({ persistence: repository, clock });

  async function saveViaWorkflow(beneficiaryId: string, text = NORMAL_TRANSCRIPT) {
    const beneficiary = repository.getSnapshot()!.beneficiaries.find((item) => item.id === beneficiaryId)!;
    expect(controller.start(beneficiary, 'declined')).toBe(true);
    if (controller.getSnapshot().phase === 'consent_required') {
      expect(controller.consent('declined', controller.getSnapshot().context!)).toBe(true);
    }
    const ctx = controller.getSnapshot().context!;
    await controller.submitTranscript(text, 'sample', ctx);
    expect(controller.continue(ctx)).toBe(true);
    for (let index = 0; index < REQUIRED_FIELD_ORDER.length; index += 1) {
      expect(controller.confirm({ ...controller.getSnapshot().engine!.activePrompt!, response: 'हाँ' })).toBe(true);
    }
    expect(controller.continue(ctx)).toBe(true);
    expect(controller.acknowledge({ identity: true, record: true, optional: true, notes: true }, ctx)).toBe(true);
    const prepared = prepareRecordFinalization(controller.getSnapshot().engine!);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error('Expected valid finalization candidate');
    const accepted = await repository.accept(prepared.candidate);
    expect(accepted.ok).toBe(true);
    controller.closeReceipt();
    now += 60_000;
    return repository.getSnapshot()!.savedVisits.at(-1)!;
  }

  return { repository, store, clock, saveViaWorkflow, advance: (ms: number) => { now += ms; } };
}

describe('P0-03 Daily Briefing (DB-T01 through DB-T07)', () => {
  it('DB-T01: reports fresh zero state and demo remaining count accurately', () => {
    const snapshot = makeSnapshot([]);
    const due = selectDueListSummary(snapshot.beneficiaries, snapshot.savedVisits);
    const briefing = selectDailyBriefing(snapshot, '2026-11-27');

    expect(due.completedCount).toBe(0);
    expect(due.remainingCount).toBe(8);
    expect(due.totalCount).toBe(8);
    expect(due.nextBeneficiary?.id).toBe('P04');

    expect(briefing).toMatchObject({
      available: true,
      today: '2026-11-27',
      month: '2026-11',
      demoList: true,
      savedTodayCount: 0,
      todayQueuedCount: 0,
      todayFailedCount: 0,
      todayAwaitingAnmCount: 0,
      todayVerifiedCount: 0,
      excludedTodayCount: 0,
      listCompletedCount: 0,
      listRemainingCount: 8,
      listTotalCount: 8,
      nextBeneficiary: due.nextBeneficiary,
      monthlyRecordedCount: 0,
      monthlyClaimReadyCount: 0,
      monthlyExcludedCount: 0,
      deliveredCorrectionCount: 0,
    });
    if (briefing.available) {
      expect(briefing.followUpSummary.totalOpen).toBe(0);
    }
  });

  it('DB-T02: counts distinct visits saved today regardless of stage or sync state while sharing due-list completion', () => {
    const visits = [
      makeSavedVisit({ id: 'v-1', beneficiaryId: 'P01', stage: 3, syncStatus: 'queued' }),
      makeSavedVisit({ id: 'v-2', beneficiaryId: 'P02', stage: 2, syncStatus: 'failed' }),
    ];
    const snapshot = makeSnapshot(visits);
    const due = selectDueListSummary(snapshot.beneficiaries, snapshot.savedVisits);
    const briefing = selectDailyBriefing(snapshot, '2026-11-27');

    expect(briefing.available).toBe(true);
    if (!briefing.available) return;
    // P02's demo item is ANC-1, so saving ANC-2 counts as saved today without falsely marking P02's ANC-1 due card done.
    expect(briefing.savedTodayCount).toBe(2);
    expect(briefing.todayQueuedCount).toBe(2);
    expect(briefing.todayFailedCount).toBe(1);
    expect(due.completedIds).toEqual(['P01']);
    expect(briefing.listCompletedCount).toBe(1);
    expect(briefing.listRemainingCount).toBe(7);
  });

  it('DB-T03: excludes IST yesterday visits even near midnight UTC rollover', () => {
    const beforeMidnightIst = makeSavedVisit({
      id: 'v-prev-ist',
      beneficiaryId: 'P04',
      instant: '2026-11-26T18:29:00.000Z', // 2026-11-26 23:59 IST
      syncStatus: 'synced',
      verified: true,
    });
    const afterMidnightIst = makeSavedVisit({
      id: 'v-curr-ist',
      beneficiaryId: 'P01',
      instant: '2026-11-26T18:30:00.000Z', // 2026-11-27 00:00 IST
      syncStatus: 'queued',
    });

    expect(dateInTimeZone(new Date('2026-11-26T18:29:00.000Z'))).toBe('2026-11-26');
    expect(dateInTimeZone(new Date('2026-11-26T18:30:00.000Z'))).toBe('2026-11-27');

    const briefing = selectDailyBriefing(makeSnapshot([beforeMidnightIst, afterMidnightIst]), '2026-11-27');
    expect(briefing.available).toBe(true);
    if (!briefing.available) return;
    expect(briefing.savedTodayCount).toBe(1);
    expect(briefing.todayQueuedCount).toBe(1);
    expect(briefing.todayVerifiedCount).toBe(0);
    expect(briefing.monthlyRecordedCount).toBe(2);
    expect(briefing.monthlyClaimReadyCount).toBe(1);
  });

  it('DB-T04: updates live across queue -> sync -> verify without duplicating records', async () => {
    const boot = setupRepo();
    const visit = await boot.saveViaWorkflow('P01', PRIMARY_TRANSCRIPT);

    const afterQueue = selectDailyBriefing(boot.repository.getSnapshot(), '2026-11-27');
    expect(afterQueue).toMatchObject({
      available: true,
      savedTodayCount: 1,
      todayQueuedCount: 1,
      todayAwaitingAnmCount: 0,
      todayVerifiedCount: 0,
      listCompletedCount: 1,
      listRemainingCount: 7,
      monthlyRecordedCount: 1,
      monthlyClaimReadyCount: 0,
    });

    await createSyncRunner({
      repository: boot.repository,
      remote: createSimulatedRemoteAdapter(boot.repository),
      clock: boot.clock,
      isOnline: () => true,
    }).run();

    const afterSync = selectDailyBriefing(boot.repository.getSnapshot(), '2026-11-27');
    expect(afterSync).toMatchObject({
      available: true,
      savedTodayCount: 1,
      todayQueuedCount: 0,
      todayAwaitingAnmCount: 1,
      todayVerifiedCount: 0,
      monthlyRecordedCount: 1,
      monthlyClaimReadyCount: 0,
    });

    const syncedVisit = boot.repository.getSnapshot()!.savedVisits.find((item) => item.id === visit.id)!;
    const verified = boot.repository.verifyVisit({
      visitId: syncedVisit.id,
      revision: syncedVisit.revision,
      expectedGeneration: boot.repository.getGeneration(),
      expectedFingerprint: getVerificationFingerprint(syncedVisit),
    });
    expect(verified.ok).toBe(true);

    const afterVerify = selectDailyBriefing(boot.repository.getSnapshot(), '2026-11-27');
    expect(afterVerify).toMatchObject({
      available: true,
      savedTodayCount: 1,
      todayQueuedCount: 0,
      todayAwaitingAnmCount: 0,
      todayVerifiedCount: 1,
      monthlyRecordedCount: 1,
      monthlyClaimReadyCount: 1,
    });
  });

  it('DB-T05: keeps visible text and spoken Hindi counts strictly synchronized', () => {
    const visits = [
      makeSavedVisit({ id: 'v-q', beneficiaryId: 'P01', syncStatus: 'queued' }),
      makeSavedVisit({ id: 'v-a', beneficiaryId: 'P02', syncStatus: 'synced' }),
      makeSavedVisit({ id: 'v-v', beneficiaryId: 'P03', syncStatus: 'synced', verified: true }),
    ];
    const briefing = selectDailyBriefing(makeSnapshot(visits), '2026-11-27');
    expect(briefing.available).toBe(true);
    if (!briefing.available) return;

    const hiFormatted = formatDailyBriefing(briefing, 'hi');
    const enFormatted = formatDailyBriefing(briefing, 'en');

    expect(hiFormatted.text).toContain('आज आपने 3 मुलाक़ातें दर्ज की हैं');
    expect(hiFormatted.text).toContain('डेमो सूची में 5 मुलाक़ातें बाकी हैं');
    expect(hiFormatted.text).toContain('आज के 1 रिकॉर्ड का सिंक बाकी है');
    expect(hiFormatted.text).toContain('आज के 1 रिकॉर्ड ANM समीक्षा बाकी हैं');
    expect(hiFormatted.text).toContain('इस महीने 1 रिकॉर्ड दस्तावेज़ी समीक्षा पूरी कर चुके हैं');

    expect(enFormatted.text).toContain('Today you saved 3 visits.');
    expect(enFormatted.text).toContain('5 of 8 remain in the demo list.');
    expect(enFormatted.text).toContain('1 saved today still awaiting sync.');
    expect(enFormatted.text).toContain('1 saved today awaiting ANM review.');
    expect(enFormatted.text).toContain('This month, 1 record is documentation-ready.');

    expect(hiFormatted.spokenHindi).toBe(enFormatted.spokenHindi);
    expect(hiFormatted.spokenHindi).toContain(numberToHindiWords(3));
    expect(hiFormatted.spokenHindi).toContain(numberToHindiWords(5));
    expect(hiFormatted.spokenHindi).toContain(numberToHindiWords(1));
  });

  it('DB-T06: returns available=false instead of zero for null or corrupt repository snapshots', () => {
    const unavailable = selectDailyBriefing(null, '2026-11-27');
    expect(unavailable).toEqual({ available: false, today: '2026-11-27' });

    const hiText = formatDailyBriefing(unavailable, 'hi');
    const enText = formatDailyBriefing(unavailable, 'en');
    expect(hiText.text).not.toMatch(/\b0\b/);
    expect(enText.text).not.toMatch(/\b0\b/);
    expect(hiText.spokenHindi).not.toMatch(/\b0\b/);

    const corruptStore = new Map<string, string>([['asha-sathi:v1', '{corrupt-json']]);
    const corruptRepo = createLocalVisitRepository({
      storage: {
        getItem: (key) => corruptStore.get(key) ?? null,
        setItem: (key, value) => {
          corruptStore.set(key, value);
        },
      },
      clock: fixedClock,
    });
    expect(corruptRepo.getSnapshot()).toBeNull();
    expect(selectDailyBriefing(corruptRepo.getSnapshot(), '2026-11-27')).toEqual({
      available: false,
      today: '2026-11-27',
    });
  });

  it('DB-T07: clears all today and monthly counters when repository is reset', async () => {
    const boot = setupRepo();
    await boot.saveViaWorkflow('P01');
    const beforeReset = selectDailyBriefing(boot.repository.getSnapshot(), '2026-11-27');
    expect(beforeReset).toMatchObject({ available: true, savedTodayCount: 1, listRemainingCount: 7 });

    expect(boot.repository.reset().ok).toBe(true);
    const afterReset = selectDailyBriefing(boot.repository.getSnapshot(), '2026-11-27');
    expect(afterReset).toMatchObject({
      available: true,
      savedTodayCount: 0,
      todayQueuedCount: 0,
      todayFailedCount: 0,
      todayAwaitingAnmCount: 0,
      todayVerifiedCount: 0,
      listCompletedCount: 0,
      listRemainingCount: 8,
      monthlyRecordedCount: 0,
      monthlyClaimReadyCount: 0,
    });
  });
});

describe('P0-04 Claim Intelligence (CI-T01 through CI-T07)', () => {
  it('CI-T01: maps queued, syncing, sync_failed, awaiting_anm, and documentation_ready reasons accurately', () => {
    const visits = [
      makeSavedVisit({ id: 'c-1', beneficiaryId: 'P01', syncStatus: 'queued' }),
      makeSavedVisit({ id: 'c-2', beneficiaryId: 'P02', syncStatus: 'syncing' }),
      makeSavedVisit({ id: 'c-3', beneficiaryId: 'P03', syncStatus: 'failed' }),
      makeSavedVisit({ id: 'c-4', beneficiaryId: 'P04', syncStatus: 'synced' }),
      makeSavedVisit({ id: 'c-5', beneficiaryId: 'P05', syncStatus: 'synced', verified: true }),
    ];
    const readiness = selectClaimReadiness(visits, '2026-11');
    const byId = new Map(readiness.items.map((item) => [item.visitId, item]));

    expect(byId.get('c-1')).toMatchObject({ category: 'localQueued', reason: 'queued' });
    expect(byId.get('c-2')).toMatchObject({ category: 'localQueued', reason: 'syncing' });
    expect(byId.get('c-3')).toMatchObject({ category: 'localQueued', reason: 'sync_failed' });
    expect(byId.get('c-4')).toMatchObject({ category: 'syncedPending', reason: 'awaiting_anm' });
    expect(byId.get('c-5')).toMatchObject({ category: 'verified', reason: 'documentation_ready' });
  });

  it('CI-T02: reconciles totals, stage breakdowns, and items exactly', () => {
    const visits = [
      makeSavedVisit({ id: 'r-1', beneficiaryId: 'P02', stage: 1, syncStatus: 'queued' }),
      makeSavedVisit({ id: 'r-2', beneficiaryId: 'P03', stage: 2, syncStatus: 'failed' }),
      makeSavedVisit({ id: 'r-3', beneficiaryId: 'P01', stage: 3, syncStatus: 'synced' }),
      makeSavedVisit({ id: 'r-4', beneficiaryId: 'P04', stage: 4, syncStatus: 'synced', verified: true }),
      makeSavedVisit({ id: 'r-5', beneficiaryId: 'P08', stage: 4, syncStatus: 'synced', verified: true }),
    ];
    const readiness = selectClaimReadiness(visits, '2026-11');
    const { totals, byStage, items } = readiness;

    expect(totals.recorded).toBe(5);
    expect(totals.recorded).toBe(totals.localQueued + totals.syncedPending + totals.verified);
    expect(totals.claimReady).toBe(totals.verified);
    expect(items).toHaveLength(totals.recorded);

    const stageSum = ([1, 2, 3, 4] as const).reduce(
      (acc, stage) => {
        const s = byStage[stage];
        expect(s.recorded).toBe(s.localQueued + s.syncedPending + s.verified);
        expect(s.claimReady).toBe(s.verified);
        return {
          recorded: acc.recorded + s.recorded,
          localQueued: acc.localQueued + s.localQueued,
          syncedPending: acc.syncedPending + s.syncedPending,
          verified: acc.verified + s.verified,
        };
      },
      { recorded: 0, localQueued: 0, syncedPending: 0, verified: 0 },
    );
    expect(stageSum).toEqual({
      recorded: totals.recorded,
      localQueued: totals.localQueued,
      syncedPending: totals.syncedPending,
      verified: totals.verified,
    });
  });

  it('CI-T03: deduplicates progressing same-ID representations and excludes conflicting IDs', () => {
    const queued = makeSavedVisit({ id: 'prog-1', beneficiaryId: 'P01', syncStatus: 'queued' });
    const verified = makeSavedVisit({ id: 'prog-1', beneficiaryId: 'P01', syncStatus: 'synced', verified: true });
    const conflictedA = makeSavedVisit({ id: 'conflict-1', beneficiaryId: 'P02', syncStatus: 'queued' });
    const conflictedB = { ...conflictedA, ancStage: 4 as const };

    const readiness = selectClaimReadiness([queued, verified, conflictedA, conflictedB], '2026-11');
    expect(readiness.totals).toEqual({
      recorded: 1,
      localQueued: 0,
      syncedPending: 0,
      verified: 1,
      claimReady: 1,
      amount: null,
    });
    expect(readiness.items.map((item) => item.visitId)).toEqual(['prog-1']);
    expect(readiness.excludedVisitIds).toEqual(['conflict-1']);
  });

  it('CI-T04: never counts stale, mismatched-revision, or pre-sync verification as claim-ready', () => {
    const baseVerified = makeSavedVisit({ id: 'stale-1', beneficiaryId: 'P01', syncStatus: 'synced', verified: true });
    const staleRevision = { ...baseVerified, id: 'stale-rev', verifiedRevision: 2 };
    const missingVerifiedAt = { ...baseVerified, id: 'stale-at', verifiedAt: null };
    const preSyncVerified = { ...baseVerified, id: 'stale-time', verifiedAt: '2026-11-27T04:31:30.000Z' };
    const queuedClaimingVerified = makeSavedVisit({ id: 'stale-queued', beneficiaryId: 'P02', syncStatus: 'queued', verified: true });

    const readiness = selectClaimReadiness(
      [staleRevision, missingVerifiedAt, preSyncVerified, queuedClaimingVerified],
      '2026-11',
    );
    expect(readiness.totals.verified).toBe(0);
    expect(readiness.totals.claimReady).toBe(0);
    expect(readiness.totals.syncedPending).toBe(3);
    expect(readiness.totals.localQueued).toBe(1);
    for (const item of readiness.items.filter((i) => i.visitId !== 'stale-queued')) {
      expect(item.reason).toBe('awaiting_anm');
    }
  });

  it('CI-T05: partitions months strictly by IST calendar visitDate across UTC rollover', () => {
    const novEndIst = makeSavedVisit({
      id: 'ist-nov',
      beneficiaryId: 'P01',
      instant: '2026-11-30T18:29:59.000Z', // 2026-11-30 23:59:59 IST
      syncStatus: 'synced',
      verified: true,
    });
    const decStartIst = makeSavedVisit({
      id: 'ist-dec',
      beneficiaryId: 'P02',
      instant: '2026-11-30T18:30:00.000Z', // 2026-12-01 00:00:00 IST
      syncStatus: 'synced',
      verified: true,
    });

    expect(novEndIst.visitDate).toBe('2026-11-30');
    expect(decStartIst.visitDate).toBe('2026-12-01');

    const nov = selectClaimReadiness([novEndIst, decStartIst], '2026-11');
    const dec = selectClaimReadiness([novEndIst, decStartIst], '2026-12');
    expect(nov.items.map((item) => item.visitId)).toEqual(['ist-nov']);
    expect(dec.items.map((item) => item.visitId)).toEqual(['ist-dec']);
  });

  it('CI-T06: excludes working drafts and invalid saved records without inflating totals', () => {
    const workingDraft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, {
      clock: fixedClock,
      createId: () => 'working-draft-id',
    });
    const unconfirmedSaved = makeSavedVisit({ id: 'bad-bp', beneficiaryId: 'P01' });
    unconfirmedSaved.bp = { ...unconfirmedSaved.bp, confirmedVersion: 0 };
    const invalidDateSaved = { ...makeSavedVisit({ id: 'bad-date', beneficiaryId: 'P02' }), visitDate: '2026-02-30' };

    const readiness = selectClaimReadiness([workingDraft, unconfirmedSaved, invalidDateSaved], '2026-11');
    expect(readiness.totals.recorded).toBe(0);
    expect(readiness.totals.claimReady).toBe(0);
    expect(readiness.items).toEqual([]);
    expect(readiness.excludedVisitIds).toEqual(['bad-bp', 'bad-date']);
  });

  it('CI-T07: summarizes blockers honestly without ever estimating monetary payouts', () => {
    const visits = [
      makeSavedVisit({ id: 'b-1', beneficiaryId: 'P01', syncStatus: 'failed' }),
      makeSavedVisit({ id: 'b-2', beneficiaryId: 'P02', syncStatus: 'synced' }),
      makeSavedVisit({ id: 'b-3', beneficiaryId: 'P03', syncStatus: 'synced', verified: true }),
    ];
    const readiness = selectClaimReadiness(visits, '2026-11');
    expect(readiness.totals.amount).toBeNull();
    for (const stage of [1, 2, 3, 4] as const) {
      expect(readiness.byStage[stage].amount).toBeNull();
    }

    const hiBlockers = formatClaimBlockers(readiness, 'hi');
    const enBlockers = formatClaimBlockers(readiness, 'en');
    expect(hiBlockers.text).toContain('1 रिकॉर्ड सिंक होने बाकी हैं (जिनमें 1 सिंक विफल हैं)');
    expect(hiBlockers.text).toContain('1 ANM समीक्षा का इंतज़ार कर रहे हैं');
    expect(hiBlockers.text).toContain('1 दस्तावेज़ी दावा-योग्य हैं');
    expect(enBlockers.text).toContain('1 waiting to sync (1 failed)');
    expect(enBlockers.text).toContain('1 awaiting ANM verification');
    expect(enBlockers.text).toContain('1 documentation-ready');
    expect(`${hiBlockers.text}${enBlockers.text}${hiBlockers.spokenHindi}`).not.toMatch(/₹|rupee|रुपय/i);
  });
});
