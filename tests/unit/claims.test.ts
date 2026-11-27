import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine, respondToConfirmation, validateForFinalization,
} from '../../src/domain/confirmation';
import { selectMonthlyClaims } from '../../src/domain/claims';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import type { AncStage, Field, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

function field<T>(value: T, evidence: string): Field<T> {
  return { value, state: 'needs_confirmation', source: 'typed', evidence: [evidence], version: 1, confirmedVersion: null, confirmedAt: null };
}

function saved({ id = 'claim-1', stage = 1, date = '2026-11-27', syncStatus = 'queued', verified = false, instant }: {
  id?: string; stage?: AncStage; date?: string; syncStatus?: Visit['syncStatus']; verified?: boolean; instant?: string;
} = {}): Visit {
  const clock = () => new Date(instant ?? `${date}T04:30:00.000Z`);
  const beneficiary = createBeneficiaries(fixedClock).find(({ ancStage }) => ancStage === stage)!;
  const draft = createWorkingDraft(beneficiary, { clock, createId: () => id });
  let state = initializeEngine({
    ...draft,
    bp: field({ systolic: 120, diastolic: 80 }, 'BP 120 by 80'),
    monthsPregnant: field(7, 'Saat mahine'),
    followUpDate: field(addCalendarDays(draft.visitDate, 7)!, 'ek hafte baad'),
  }, `claim-session-${id}`);
  for (const name of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, name);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, clock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, clock);
  const result = validateForFinalization(state);
  if (!result.ok) throw new Error('Invalid test fixture');
  const time = clock().getTime();
  return {
    ...result.candidate.visit,
    status: 'saved', savedAt: new Date(time + 60_000).toISOString(), syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(time + 120_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(time + 180_000).toISOString() : null,
    verifiedRevision: verified ? 1 : null,
  };
}

describe('pure monthly claim projection (I17)', () => {
  it('groups saved visits by selected ANC stage and separates all three statuses with blank amounts', () => {
    const visits = [saved({ id: 'a', stage: 1 }), saved({ id: 'b', stage: 2, syncStatus: 'synced' }),
      saved({ id: 'c', stage: 3, syncStatus: 'synced', verified: true }), saved({ id: 'd', stage: 4, syncStatus: 'failed' })];
    const result = selectMonthlyClaims(visits, '2026-11');
    expect(result.totals).toEqual({ recorded: 4, localQueued: 2, syncedPending: 1, verified: 1, claimReady: 1, amount: null });
    for (const stage of [1, 2, 3, 4] as const) {
      expect(result.byStage[stage].recorded).toBe(1);
      expect(result.byStage[stage].amount).toBeNull();
    }
    expect(result.excludedVisitIds).toEqual([]);
    expect(Object.isFrozen(result.byStage[1])).toBe(true);
  });

  it('excludes working drafts and adjacent months using visitDate, not host/UTC month', () => {
    const draft = createWorkingDraft(createBeneficiaries(fixedClock)[0]!, { clock: fixedClock, createId: () => 'working-only' });
    const records = [draft, saved({ id: 'oct', date: '2026-10-31' }), saved({ id: 'first', date: '2026-11-01' }),
      saved({ id: 'last', date: '2026-11-30' }), saved({ id: 'dec', instant: '2026-11-30T19:00:00.000Z' })];
    expect(records[4]?.visitDate).toBe('2026-12-01');
    expect(selectMonthlyClaims(records, '2026-11').totals.recorded).toBe(2);
    expect(selectMonthlyClaims(records, '2026-12').totals.recorded).toBe(1);
    expect(selectMonthlyClaims([draft], '2026-11').totals.claimReady).toBe(0);
  });

  it.each(['queued', 'failed', 'syncing'] as const)('counts %s once as local queued', (syncStatus) => {
    const visit = saved({ syncStatus });
    const result = selectMonthlyClaims([visit, visit, structuredClone(visit)], '2026-11');
    expect(result.totals.localQueued).toBe(1);
    expect(result.totals.recorded).toBe(1);
    expect(result.totals.claimReady).toBe(0);
  });

  it('deduplicates repeated sync/verification representations without order-dependent counts', () => {
    const visits = [saved(), saved({ syncStatus: 'synced' }), saved({ syncStatus: 'synced', verified: true }),
      saved({ syncStatus: 'synced', verified: true })];
    const result = selectMonthlyClaims(visits, '2026-11');
    expect(result.totals).toEqual({ recorded: 1, localQueued: 0, syncedPending: 0, verified: 1, claimReady: 1, amount: null });
    expect(selectMonthlyClaims([...visits].reverse(), '2026-11')).toEqual(result);
  });

  it.each([
    { verifiedRevision: 2 }, { verifiedRevision: null }, { verifiedAt: null },
    { verifiedAt: '2026-11-27T04:31:00.000Z' }, { verifiedAt: 'not-a-time' }, { verificationStatus: 'pending' as const },
  ])('never treats invalid or non-current verification %j as claim-ready', (patch) => {
    const visit = { ...saved({ syncStatus: 'synced', verified: true }), ...patch };
    const result = selectMonthlyClaims([visit], '2026-11');
    expect(result.totals).toMatchObject({ recorded: 1, syncedPending: 1, verified: 0, claimReady: 0 });
  });

  it('does not promote a queued record merely because verification metadata says verified', () => {
    const result = selectMonthlyClaims([saved({ verified: true })], '2026-11');
    expect(result.totals).toMatchObject({ recorded: 1, localQueued: 1, claimReady: 0 });
  });

  it.each([
    { syncStatus: 'not_queued' as const }, { syncedAt: null, syncStatus: 'synced' as const },
    { savedAt: null }, { savedAt: '2026-11-27T04:29:00.000Z' },
    { syncedAt: '2026-11-27T04:30:00.000Z', syncStatus: 'synced' as const },
    { visitDate: '2026-02-31' }, { ancStage: 5 as AncStage }, { beneficiaryId: '' },
  ])('reports malformed saved record %j instead of counting it', (patch) => {
    const result = selectMonthlyClaims([{ ...saved(), ...patch }], '2026-11');
    expect(result.totals.recorded).toBe(0);
    expect(result.excludedVisitIds).toEqual(['claim-1']);
  });

  it('excludes unsupported revisions and unconfirmed clinical payloads', () => {
    const revision = { ...saved(), revision: 2 } as unknown as Visit;
    const unconfirmed = saved({ id: 'unconfirmed' });
    unconfirmed.bp = { ...unconfirmed.bp, confirmedVersion: 0 };
    const result = selectMonthlyClaims([revision, unconfirmed], '2026-11');
    expect(result.totals.recorded).toBe(0);
    expect(result.excludedVisitIds).toEqual(['claim-1', 'unconfirmed']);
  });

  it('never makes sparse, empty or malformed evidence claim-ready (independent QA regression)', () => {
    for (const evidence of [new Array<string>(1), [''], ['   '], [null] as unknown as string[], 'BP 120/80' as unknown as string[]]) {
      const visit = saved({ syncStatus: 'synced', verified: true });
      visit.bp = { ...visit.bp, evidence };
      const result = selectMonthlyClaims([visit], '2026-11');
      expect(result.totals.recorded).toBe(0);
      expect(result.totals.claimReady).toBe(0);
      expect(result.excludedVisitIds).toEqual(['claim-1']);
    }
  });

  it('rejects conflicting duplicate identity, stage, clinical values or calendar date conservatively', () => {
    const original = saved();
    const clinical = structuredClone(original);
    clinical.bp.value!.systolic = 130;
    const variants = [
      { ...original, beneficiaryId: 'P08' }, { ...original, ancStage: 4 as const },
      { ...original, visitDate: '2026-12-01' }, clinical,
    ];
    for (const variant of variants) {
      const result = selectMonthlyClaims([original, variant], '2026-11');
      expect(result.totals.recorded).toBe(0);
      expect(result.excludedVisitIds).toEqual(['claim-1']);
      expect(selectMonthlyClaims([variant, original], '2026-11')).toEqual(result);
    }
  });

  it('never counts two representations of one ID across different months', () => {
    const original = saved();
    const changed = { ...original, visitDate: '2026-12-01' };
    expect(selectMonthlyClaims([original, changed], '2026-11').totals.recorded).toBe(0);
    expect(selectMonthlyClaims([original, changed], '2026-12').totals.recorded).toBe(0);
  });

  it('returns zero readable counters for an empty month without amounts or input mutation', () => {
    const input = [saved()];
    const snapshot = structuredClone(input);
    const result = selectMonthlyClaims(input, '2027-01');
    expect(result.totals.recorded).toBe(0);
    expect(result.totals.amount).toBeNull();
    expect(input).toEqual(snapshot);
    expect(Object.keys(result.byStage)).toEqual(['1', '2', '3', '4']);
  });

  it.each(['2026-13', '2026-00', '2026-1', '0000-01', '2026-11-27', 'November 2026'])('rejects invalid month %s', (month) => {
    expect(() => selectMonthlyClaims([], month)).toThrow(RangeError);
  });
});
