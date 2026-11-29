import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  createCorrectionWorkingVisit,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
  type FinalizationCandidate,
} from '../../src/domain/confirmation';
import { dateInTimeZone } from '../../src/domain/clock';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import {
  calendarDayDiff,
  followUpTaskId,
  formatFollowUpBriefing,
  selectFollowUpSummary,
  selectFollowUpTasks,
} from '../../src/domain/followUpPlanner';
import { selectDailyBriefing, selectDueListSummary } from '../../src/domain/dailyBriefing';
import { prepareRecordFinalization } from '../../src/domain/process';
import type { AncStage, Field, FollowUpDraftLink, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import type { LocalVisitRepository, PersistedWorkingDraft } from '../../src/services/persistence/contracts';
import { createLocalVisitRepository } from '../../src/services/persistence/localRepository';
import { getVerificationFingerprint } from '../../src/services/persistence/schema';
import { createSimulatedRemoteAdapter, createSyncRunner } from '../../src/services/sync';

function createMemoryStorage() {
  const map = new Map<string, string>();
  let failWrite = false;
  return {
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (failWrite) throw new DOMException('QuotaExceeded', 'QuotaExceededError');
        map.set(key, value);
      },
    },
    setFailWrite: (next: boolean) => {
      failWrite = next;
    },
  };
}

function setupRepo(initialInstant = '2026-11-10T04:30:00.000Z') {
  let now = Date.parse(initialInstant);
  const clock = () => new Date(now);
  const mem = createMemoryStorage();
  const repository = createLocalVisitRepository({ storage: mem.storage, clock });
  return {
    repository,
    clock,
    setNow: (iso: string) => {
      now = Date.parse(iso);
    },
    advance: (ms: number) => {
      now += ms;
    },
    setFailWrite: mem.setFailWrite,
  };
}

function makeConfirmedField<T>(value: T, evidence: string, confirmedAt: string): Field<T> {
  return {
    value,
    state: 'confirmed',
    source: 'typed',
    evidence: [evidence],
    version: 1,
    confirmedVersion: 1,
    confirmedAt,
  };
}

function makeSavedVisit({
  id,
  beneficiaryId = 'P01',
  stage,
  visitDate = '2026-11-10',
  followUpDate,
  instant,
  revision = 1,
  syncStatus = 'queued',
  verified = false,
}: {
  id: string;
  beneficiaryId?: string;
  stage?: AncStage;
  visitDate?: string;
  followUpDate?: string | null;
  instant?: string;
  revision?: number;
  syncStatus?: Visit['syncStatus'];
  verified?: boolean;
}): Visit {
  const baseMs = Date.parse(instant ?? `${visitDate}T04:30:00.000Z`);
  const targetClock = () => new Date(baseMs);
  const baseBeneficiary = createBeneficiaries(fixedClock).find((b) => b.id === beneficiaryId)!;
  const beneficiary = stage ? { ...baseBeneficiary, ancStage: stage } : baseBeneficiary;
  const draft = {
    ...createWorkingDraft(beneficiary, { clock: targetClock, createId: () => id }),
    visitDate,
  };
  const confirmedAt = new Date(baseMs + 10_000).toISOString();
  const nextDate = followUpDate === undefined ? addCalendarDays(visitDate, 7)! : followUpDate;
  let state = initializeEngine(
    {
      ...draft,
      bp: makeConfirmedField({ systolic: 120, diastolic: 80 }, 'BP 120 by 80', confirmedAt),
      monthsPregnant: makeConfirmedField(7, 'Saat mahine', confirmedAt),
      followUpDate: nextDate
        ? makeConfirmedField(nextDate, `Follow-up ${nextDate}`, confirmedAt)
        : draft.followUpDate,
    },
    `sess-${id}-r${revision}`,
  );
  if (!nextDate) {
    // Allow unit fixture for missing/unconfirmed followUpDate by returning saved-like object directly.
    const savedAt = new Date(baseMs + 60_000).toISOString();
    return {
      ...state.visit,
      revision,
      status: 'saved',
      savedAt,
      syncStatus,
      syncedAt: syncStatus === 'synced' ? new Date(baseMs + 120_000).toISOString() : null,
      verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
      verifiedAt: verified ? new Date(baseMs + 180_000).toISOString() : null,
      verifiedRevision: verified ? revision : null,
    };
  }
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, () => new Date(baseMs + 20_000)).state;
  }
  state = acknowledgeFinalReview(
    state,
    { identity: true, record: true, optional: true, notes: true },
    () => new Date(baseMs + 30_000),
  );
  const res = validateForFinalization(state);
  if (!res.ok) throw new Error(`Invalid fixture ${id}`);
  return {
    ...res.candidate.visit,
    revision,
    status: 'saved',
    savedAt: new Date(baseMs + 60_000).toISOString(),
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(baseMs + 120_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(baseMs + 180_000).toISOString() : null,
    verifiedRevision: verified ? revision : null,
  };
}

function buildPreparedDraft(
  repository: LocalVisitRepository,
  clock: () => Date,
  {
    visitId,
    beneficiaryId,
    transcript,
    followUpTask,
  }: {
    visitId: string;
    beneficiaryId: string;
    transcript: string;
    followUpTask?: FollowUpDraftLink;
  },
): { draft: PersistedWorkingDraft; candidate: FinalizationCandidate } {
  const beneficiary = repository.getSnapshot()!.beneficiaries.find((b) => b.id === beneficiaryId)!;
  const now = clock();
  const createdClock = () => new Date(now.getTime() - 10_000);
  const confirmClock = () => new Date(now.getTime() - 5_000);
  const ackClock = () => new Date(now.getTime() - 1_000);
  const baseDraft = createWorkingDraft(beneficiary, { clock: createdClock, createId: () => visitId });
  const confirmedAt = confirmClock().toISOString();
  const visitDate = dateInTimeZone(createdClock());
  const matchDays = transcript.includes('do hafte') ? 14 : transcript.includes('ek mahine') ? 30 : 7;
  let engine = initializeEngine(
    {
      ...baseDraft,
      bp: makeConfirmedField({ systolic: 120, diastolic: 80 }, 'BP 120 by 80', confirmedAt),
      monthsPregnant: makeConfirmedField(7, 'Saat mahine', confirmedAt),
      followUpDate: makeConfirmedField(addCalendarDays(visitDate, matchDays)!, transcript, confirmedAt),
    },
    `sess-${visitId}`,
  );
  for (const field of REQUIRED_FIELD_ORDER) {
    engine = beginConfirmation(engine, field);
    engine = respondToConfirmation(engine, { ...engine.activePrompt!, response: 'हाँ' }, confirmClock).state;
  }
  engine = acknowledgeFinalReview(
    engine,
    { identity: true, record: true, optional: true, notes: true },
    ackClock,
  );
  const finalized = prepareRecordFinalization(engine);
  if (!finalized.ok) throw new Error('Could not prepare candidate');
  const draft: PersistedWorkingDraft = {
    visit: engine.visit,
    transcriptInput: transcript,
    submittedTranscript: transcript,
    inputMode: 'typed',
    step: 'review',
    updatedAt: ackClock().toISOString(),
    ...(followUpTask ? { followUpTask } : {}),
  };
  return { draft, candidate: finalized.candidate };
}

async function saveVisitToRepo(
  repository: LocalVisitRepository,
  clock: () => Date,
  options: {
    visitId: string;
    beneficiaryId: string;
    transcript: string;
    followUpTask?: FollowUpDraftLink;
  },
) {
  const { draft, candidate } = buildPreparedDraft(repository, clock, options);
  const savedDraft = repository.saveDraft(draft);
  if (!savedDraft.ok) throw new Error(`saveDraft failed: ${savedDraft.code}`);
  const accepted = await repository.accept(candidate);
  return { accepted, candidate };
}

describe('P1-02 Smart Follow-up Planner (FP-T01 through FP-T15)', () => {
  it('FP-T01: returns 0 tasks for empty/working draft and 1 open task for confirmed saved visit', () => {
    const p01 = createBeneficiaries(fixedClock)[0]!;
    const working = createWorkingDraft(p01, { clock: fixedClock, createId: () => 'w-1' });
    expect(selectFollowUpTasks([], [], [], '2026-11-27')).toEqual([]);
    expect(selectFollowUpTasks([working], [], [], '2026-11-27')).toEqual([]);

    const saved = makeSavedVisit({
      id: 'v-1',
      beneficiaryId: 'P01',
      visitDate: '2026-11-20',
      followUpDate: '2026-11-27',
    });
    const tasks = selectFollowUpTasks([saved], [], [], '2026-11-27');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: followUpTaskId('v-1'),
      sourceVisitId: 'v-1',
      sourceRevision: 1,
      beneficiaryId: 'P01',
      visitDate: '2026-11-20',
      dueDate: '2026-11-27',
      status: 'today',
      overdueDays: 0,
      awaitingDateCorrection: false,
      completedByVisitId: null,
    });
  });

  it('FP-T02: ignores unconfirmed/invalid followUpDate and uses latest canonical revision when superseded', () => {
    const unconfirmed = makeSavedVisit({
      id: 'v-unconf',
      beneficiaryId: 'P01',
      visitDate: '2026-11-10',
      followUpDate: null,
    });
    const preVisitFollowUp = makeSavedVisit({
      id: 'v-before',
      beneficiaryId: 'P02',
      visitDate: '2026-11-10',
      followUpDate: '2026-11-15',
    });
    const corruptedDate: Visit = {
      ...preVisitFollowUp,
      followUpDate: { ...preVisitFollowUp.followUpDate, value: '2026-11-05' },
    };

    const r1 = makeSavedVisit({
      id: 'v-rev',
      beneficiaryId: 'P03',
      visitDate: '2026-11-10',
      followUpDate: '2026-11-15',
      revision: 1,
      syncStatus: 'synced',
    });
    const r2 = makeSavedVisit({
      id: 'v-rev',
      beneficiaryId: 'P03',
      visitDate: '2026-11-10',
      followUpDate: '2026-11-29',
      revision: 2,
      syncStatus: 'queued',
    });

    const tasks = selectFollowUpTasks([unconfirmed, corruptedDate, r1, r2], [], [], '2026-11-27');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      sourceVisitId: 'v-rev',
      sourceRevision: 2,
      dueDate: '2026-11-29',
      status: 'upcoming',
    });
  });

  it('FP-T03: keeps 8-beneficiary base ANC due list distinct and never inflates savedToday or monthly counts', async () => {
    const env = setupRepo('2026-11-20T04:30:00.000Z');
    const sourceRes = await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'anc-p02',
      beneficiaryId: 'P02',
      transcript: '4 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });
    expect(sourceRes.accepted.ok).toBe(true);

    env.setNow('2026-11-27T04:30:00.000Z');
    const snapBefore = env.repository.getSnapshot()!;
    const dueBefore = selectDueListSummary(snapBefore.beneficiaries, snapBefore.savedVisits);
    expect(dueBefore.totalCount).toBe(8);
    expect(dueBefore.completedIds).toEqual(['P02']);
    expect(dueBefore.remainingCount).toBe(7);

    const tasks = selectFollowUpTasks(snapBefore.savedVisits, [], [], '2026-11-27');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.status).toBe('today');

    const briefingBefore = selectDailyBriefing(snapBefore, '2026-11-27');
    expect(briefingBefore.available).toBe(true);
    if (briefingBefore.available) {
      expect(briefingBefore.savedTodayCount).toBe(0);
      expect(briefingBefore.listTotalCount).toBe(8);
      expect(briefingBefore.listRemainingCount).toBe(7);
      expect(briefingBefore.followUpSummary.todayCount).toBe(1);
    }
  });

  it('FP-T04: handles IST calendar boundaries across UTC midnight, month/year rollover, and leap days', () => {
    // 2026-11-26T18:29:59Z = 2026-11-26 23:59:59 IST; 18:30:00Z = 2026-11-27 00:00:00 IST
    expect(dateInTimeZone(new Date('2026-11-26T18:29:59.000Z'))).toBe('2026-11-26');
    expect(dateInTimeZone(new Date('2026-11-26T18:30:00.000Z'))).toBe('2026-11-27');

    expect(calendarDayDiff('2026-11-30', '2026-12-01')).toBe(1);
    expect(calendarDayDiff('2026-12-31', '2027-01-01')).toBe(1);
    expect(calendarDayDiff('2024-02-28', '2024-03-01')).toBe(2);
    expect(calendarDayDiff('2028-02-28', '2028-02-29')).toBe(1);
    expect(calendarDayDiff('2028-02-29', '2028-03-01')).toBe(1);
    expect(calendarDayDiff('2027-02-28', '2027-03-01')).toBe(1);
    expect(() => calendarDayDiff('2026-02-30', '2026-03-01')).toThrow(RangeError);
    expect(() => selectFollowUpTasks([], [], [], '2026-02-29')).toThrow(RangeError);

    const leapSource = makeSavedVisit({
      id: 'leap-v',
      beneficiaryId: 'P01',
      visitDate: '2028-02-25',
      followUpDate: '2028-02-29',
    });
    expect(selectFollowUpTasks([leapSource], [], [], '2028-02-29')[0]?.status).toBe('today');
    expect(selectFollowUpTasks([leapSource], [], [], '2028-03-02')[0]).toMatchObject({
      status: 'overdue',
      overdueDays: 2,
    });
  });

  it('FP-T05 & FP-T06: keeps same-date/same-patient tasks distinct and strictly isolates both Sunitas', () => {
    const p01VisitA = makeSavedVisit({
      id: 'p01-a',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-11-10',
      followUpDate: '2026-11-27',
    });
    const p01VisitB = makeSavedVisit({
      id: 'p01-b',
      beneficiaryId: 'P01',
      stage: 3,
      visitDate: '2026-11-20',
      followUpDate: '2026-11-27',
    });
    const p05Visit = makeSavedVisit({
      id: 'p05-a',
      beneficiaryId: 'P05',
      stage: 2,
      visitDate: '2026-11-18',
      followUpDate: '2026-11-25',
    });

    const tasks = selectFollowUpTasks([p01VisitA, p01VisitB, p05Visit], [], [], '2026-11-27');
    expect(tasks.map((t) => `${t.id}:${t.beneficiaryId}:${t.status}:${t.overdueDays}`)).toEqual([
      'followup:p05-a:P05:overdue:2',
      'followup:p01-a:P01:today:0',
      'followup:p01-b:P01:today:0',
    ]);
  });

  it('FP-T07 & FP-T08: discarding a follow-up draft or saving an unrelated visit never closes the follow-up task', async () => {
    const env = setupRepo('2026-11-15T04:30:00.000Z');
    await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'src-p01',
      beneficiaryId: 'P01',
      transcript: '6 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });

    env.setNow('2026-11-27T04:30:00.000Z');
    const source = env.repository.getSnapshot()!.savedVisits[0]!;
    const link: FollowUpDraftLink = {
      taskId: followUpTaskId(source.id),
      sourceVisitId: source.id,
      sourceRevision: source.revision,
      dueDate: source.followUpDate.value!,
    };

    // FP-T07: open linked draft and discard -> task stays overdue
    const { draft } = buildPreparedDraft(env.repository, env.clock, {
      visitId: 'abandoned-fu',
      beneficiaryId: 'P01',
      transcript: '7 mahine, BP 120 by 80, ek hafte baad follow-up.',
      followUpTask: link,
    });
    expect(env.repository.saveDraft(draft).ok).toBe(true);
    expect(env.repository.discard('abandoned-fu').ok).toBe(true);

    let snap = env.repository.getSnapshot()!;
    expect(snap.followUpCompletions).toEqual([]);
    expect(selectFollowUpTasks(snap.savedVisits, [], snap.followUpCompletions, '2026-11-27')[0]?.status).toBe('overdue');

    // FP-T08: unrelated visit for same P01 (no followUpTask link) -> original task stays overdue
    env.advance(60_000);
    const unrelated = await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'unrelated-p01',
      beneficiaryId: 'P01',
      transcript: '7 mahine, BP 124 by 80, do hafte baad follow-up.',
    });
    expect(unrelated.accepted.ok).toBe(true);

    snap = env.repository.getSnapshot()!;
    expect(snap.followUpCompletions).toEqual([]);
    const tasks = selectFollowUpTasks(snap.savedVisits, [], snap.followUpCompletions, '2026-11-27');
    expect(tasks.find((t) => t.sourceVisitId === 'src-p01')?.status).toBe('overdue');
    expect(tasks.find((t) => t.sourceVisitId === 'unrelated-p01')?.status).toBe('upcoming');
  });

  it('FP-T09, FP-T10, FP-T11: linked save completes once with idempotent retry, handles write failure, and rejects stale or duplicate completion', async () => {
    const env = setupRepo('2026-11-15T04:30:00.000Z');
    await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'src-1',
      beneficiaryId: 'P01',
      transcript: '6 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });
    env.setNow('2026-11-27T04:30:00.000Z');
    const source = env.repository.getSnapshot()!.savedVisits[0]!;
    const link: FollowUpDraftLink = {
      taskId: followUpTaskId(source.id),
      sourceVisitId: source.id,
      sourceRevision: source.revision,
      dueDate: source.followUpDate.value!,
    };

    // FP-T10a: wrong due date / wrong revision -> FOLLOW_UP_LINK_STALE
    const staleDate = buildPreparedDraft(env.repository, env.clock, {
      visitId: 'fu-stale-date',
      beneficiaryId: 'P01',
      transcript: '7 mahine, BP 120 by 80, ek hafte baad follow-up.',
      followUpTask: { ...link, dueDate: '2026-11-29' },
    });
    expect(env.repository.saveDraft(staleDate.draft).ok).toBe(true);
    expect(await env.repository.accept(staleDate.candidate)).toEqual({ ok: false, code: 'FOLLOW_UP_LINK_STALE' });
    expect(env.repository.discard('fu-stale-date').ok).toBe(true);

    // FP-T10b: storage write failure keeps task open, then retry succeeds once + duplicate accept returns 1 completion (FP-T09)
    const { draft, candidate } = buildPreparedDraft(env.repository, env.clock, {
      visitId: 'fu-ok',
      beneficiaryId: 'P01',
      transcript: '7 mahine, BP 120 by 80, ek hafte baad follow-up.',
      followUpTask: link,
    });
    expect(env.repository.saveDraft(draft).ok).toBe(true);
    env.setFailWrite(true);
    expect(await env.repository.accept(candidate)).toEqual({ ok: false, code: 'STORAGE_WRITE_FAILED' });
    expect(env.repository.getSnapshot()?.followUpCompletions).toHaveLength(0);

    env.setFailWrite(false);
    const firstAccept = await env.repository.accept(candidate);
    expect(firstAccept).toMatchObject({ ok: true, duplicate: false });
    const retryAccept = await env.repository.accept(candidate);
    expect(retryAccept).toMatchObject({ ok: true, duplicate: true });

    const snap = env.repository.getSnapshot()!;
    expect(snap.followUpCompletions).toHaveLength(1);
    expect(snap.followUpCompletions?.[0]).toMatchObject({
      taskId: link.taskId,
      sourceVisitId: 'src-1',
      sourceRevisionAtCompletion: 1,
      dueDateAtCompletion: '2026-11-22',
      completedByVisitId: 'fu-ok',
    });

    // FP-T11: another visit trying to complete the already-completed taskId -> FOLLOW_UP_ALREADY_COMPLETED
    env.advance(60_000);
    const secondAttempt = buildPreparedDraft(env.repository, env.clock, {
      visitId: 'fu-dup',
      beneficiaryId: 'P01',
      transcript: '7 mahine, BP 118 by 78, ek hafte baad follow-up.',
      followUpTask: link,
    });
    expect(env.repository.saveDraft(secondAttempt.draft).ok).toBe(true);
    expect(await env.repository.accept(secondAttempt.candidate)).toEqual({
      ok: false,
      code: 'FOLLOW_UP_ALREADY_COMPLETED',
    });
  });

  it('FP-T12, FP-T13, FP-T14, FP-T15: handles open & completed source revisions, stale link rejection, and follow-up chains', async () => {
    const env = setupRepo('2026-11-15T04:30:00.000Z');
    await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'open-src',
      beneficiaryId: 'P01',
      transcript: '6 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });
    env.advance(60_000);
    await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'comp-src',
      beneficiaryId: 'P05',
      transcript: '5 mahine, BP 118 by 76, ek hafte baad follow-up.',
    });

    await createSyncRunner({
      repository: env.repository,
      remote: createSimulatedRemoteAdapter(env.repository),
      clock: env.clock,
      isOnline: () => true,
    }).run();

    // Complete P05's follow-up first, generating fu-p05 with its own next follow-up date (FP-T15)
    env.setNow('2026-11-22T04:30:00.000Z');
    const compSrc = env.repository.getSnapshot()!.savedVisits.find((v) => v.id === 'comp-src')!;
    const compLink: FollowUpDraftLink = {
      taskId: followUpTaskId(compSrc.id),
      sourceVisitId: compSrc.id,
      sourceRevision: compSrc.revision,
      dueDate: compSrc.followUpDate.value!,
    };
    const fuSave = await saveVisitToRepo(env.repository, env.clock, {
      visitId: 'fu-p05',
      beneficiaryId: 'P05',
      transcript: '6 mahine, BP 116 by 74, do hafte baad follow-up.',
      followUpTask: compLink,
    });
    expect(fuSave.accepted.ok).toBe(true);

    // FP-T15: fu-p05 generates its own open follow-up while comp-src stays completed
    let snap = env.repository.getSnapshot()!;
    let tasks = selectFollowUpTasks(snap.savedVisits, snap.correctionRequests, snap.followUpCompletions, '2026-11-22');
    expect(tasks.find((t) => t.sourceVisitId === 'comp-src')).toMatchObject({
      status: 'completed',
      completedByVisitId: 'fu-p05',
    });
    expect(tasks.find((t) => t.sourceVisitId === 'fu-p05')).toMatchObject({
      status: 'upcoming',
      dueDate: '2026-12-06',
    });

    // FP-T12 + FP-T14: request followUpDate correction on open-src (r1) while keeping a stale r1 draft link
    env.setNow('2026-11-25T04:30:00.000Z');
    const openSrcR1 = env.repository.getSnapshot()!.savedVisits.find((v) => v.id === 'open-src')!;
    const staleOpenDraft = buildPreparedDraft(env.repository, env.clock, {
      visitId: 'fu-p01-stale',
      beneficiaryId: 'P01',
      transcript: '7 mahine, BP 122 by 80, ek hafte baad follow-up.',
      followUpTask: {
        taskId: followUpTaskId(openSrcR1.id),
        sourceVisitId: openSrcR1.id,
        sourceRevision: 1,
        dueDate: openSrcR1.followUpDate.value!,
      },
    });
    // Request correction on open-src AND comp-src
    const reqOpen = env.repository.requestCorrection({
      visitId: 'open-src',
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(openSrcR1),
      expectedGeneration: env.repository.getGeneration(),
      requestId: 'corr-open',
      fields: ['followUpDate'],
      reason: 'Date should be 2026-11-30',
    });
    expect(reqOpen.ok).toBe(true);

    const compSrcLatest = env.repository.getSnapshot()!.savedVisits.find((v) => v.id === 'comp-src')!;
    const reqComp = env.repository.requestCorrection({
      visitId: 'comp-src',
      expectedRevision: 1,
      expectedFingerprint: getVerificationFingerprint(compSrcLatest),
      expectedGeneration: env.repository.getGeneration(),
      requestId: 'corr-comp',
      fields: ['followUpDate'],
      reason: 'Update follow-up date on completed source',
    });
    expect(reqComp.ok).toBe(true);

    snap = env.repository.getSnapshot()!;
    tasks = selectFollowUpTasks(snap.savedVisits, snap.correctionRequests, snap.followUpCompletions, '2026-11-25');
    // FP-T12: open source shows awaitingDateCorrection: true
    expect(tasks.find((t) => t.sourceVisitId === 'open-src')?.awaitingDateCorrection).toBe(true);
    // FP-T13: completed source keeps completed status & awaitingDateCorrection: false
    expect(tasks.find((t) => t.sourceVisitId === 'comp-src')).toMatchObject({
      status: 'completed',
      awaitingDateCorrection: false,
      completedByVisitId: 'fu-p05',
    });

    // Commit correction r2 for open-src changing followUpDate to 2026-11-30
    env.advance(60_000);
    const r2WorkingBase = createCorrectionWorkingVisit(openSrcR1, ['followUpDate']);
    const nowR2 = env.clock();
    const r2ConfirmedAt = nowR2.toISOString();
    let r2Engine = initializeEngine(
      {
        ...r2WorkingBase,
        followUpDate: makeConfirmedField('2026-11-30', 'Updated 2026-11-30', r2ConfirmedAt),
      },
      'sess-corr-open',
    );
    r2Engine = beginConfirmation(r2Engine, 'followUpDate');
    r2Engine = respondToConfirmation(
      r2Engine,
      { ...r2Engine.activePrompt!, response: 'हाँ' },
      () => new Date(nowR2.getTime() + 1_000),
    ).state;
    r2Engine = acknowledgeFinalReview(
      r2Engine,
      { identity: true, record: true, optional: true, notes: true },
      () => new Date(nowR2.getTime() + 2_000),
    );
    const r2Final = prepareRecordFinalization(r2Engine);
    expect(r2Final.ok).toBe(true);
    if (!r2Final.ok) throw new Error('Expected valid r2 finalization');

    expect(
      env.repository.saveDraft({
        visit: r2Engine.visit,
        transcriptInput: '2026-11-30',
        submittedTranscript: '2026-11-30',
        inputMode: 'typed',
        step: 'review',
        updatedAt: new Date(nowR2.getTime() + 2_000).toISOString(),
        correction: {
          requestId: 'corr-open',
          targetRevision: 1,
          resolutions: {
            followUpDate: {
              field: 'followUpDate',
              kind: 'edited',
              explanation: 'Updated to 2026-11-30',
              resolvedAt: r2ConfirmedAt,
            },
          },
        },
      }).ok,
    ).toBe(true);

    env.advance(5_000);
    const committed = await env.repository.commitCorrection({
      requestId: 'corr-open',
      targetRevision: 1,
      expectedGeneration: env.repository.getGeneration(),
      candidate: r2Final.candidate,
      resolutions: [
        {
          field: 'followUpDate',
          kind: 'edited',
          explanation: 'Updated to 2026-11-30',
          resolvedAt: r2ConfirmedAt,
        },
      ],
    });
    expect(committed.ok).toBe(true);

    // Before sync: still awaitingDateCorrection because status === 'resubmitted_locally', date already updated to r2
    snap = env.repository.getSnapshot()!;
    tasks = selectFollowUpTasks(snap.savedVisits, snap.correctionRequests, snap.followUpCompletions, '2026-11-25');
    expect(tasks.find((t) => t.sourceVisitId === 'open-src')).toMatchObject({
      sourceRevision: 2,
      dueDate: '2026-11-30',
      status: 'upcoming',
      awaitingDateCorrection: true,
    });

    // Sync r2 -> resolved_after_sync -> awaitingDateCorrection clears!
    env.advance(60_000);
    await createSyncRunner({
      repository: env.repository,
      remote: createSimulatedRemoteAdapter(env.repository),
      clock: env.clock,
      isOnline: () => true,
    }).run();

    snap = env.repository.getSnapshot()!;
    tasks = selectFollowUpTasks(snap.savedVisits, snap.correctionRequests, snap.followUpCompletions, '2026-11-25');
    expect(tasks.find((t) => t.sourceVisitId === 'open-src')).toMatchObject({
      sourceRevision: 2,
      dueDate: '2026-11-30',
      status: 'upcoming',
      awaitingDateCorrection: false,
    });

    // FP-T14: old r1 draft link is now rejected as FOLLOW_UP_LINK_STALE
    expect(env.repository.saveDraft(staleOpenDraft.draft).ok).toBe(true);
    expect(await env.repository.accept(staleOpenDraft.candidate)).toEqual({
      ok: false,
      code: 'FOLLOW_UP_LINK_STALE',
    });
  });

  it('formats follow-up schedule summaries accurately in Hindi and English', () => {
    const baseTasks = selectFollowUpTasks(
      [
        makeSavedVisit({ id: 't-over', beneficiaryId: 'P01', visitDate: '2026-11-10', followUpDate: '2026-11-20' }),
        makeSavedVisit({ id: 't-today', beneficiaryId: 'P02', visitDate: '2026-11-15', followUpDate: '2026-11-27' }),
        makeSavedVisit({ id: 't-up', beneficiaryId: 'P03', visitDate: '2026-11-20', followUpDate: '2026-12-01' }),
      ],
      [],
      [],
      '2026-11-27',
    );
    const summary = selectFollowUpSummary(baseTasks, '2026-11-27');
    expect(summary).toMatchObject({
      totalOpen: 3,
      overdueCount: 1,
      todayCount: 1,
      upcomingCount: 1,
      completedTodayCount: 0,
    });
    expect(formatFollowUpBriefing(summary, 'hi')).toContain('1 देर से, 1 आज के लिए, 1 आने वाले');
    expect(formatFollowUpBriefing(summary, 'en')).toContain('1 overdue, 1 due today, 1 upcoming');

    const empty = selectFollowUpSummary([], '2026-11-27');
    expect(formatFollowUpBriefing(empty, 'hi')).toContain('बाकी नहीं है');
    expect(formatFollowUpBriefing(empty, 'en')).toContain('No scheduled follow-up tasks');
  });
});
