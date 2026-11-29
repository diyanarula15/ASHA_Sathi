import { describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  initializeEngine,
  respondToConfirmation,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { addCalendarDays } from '../../src/domain/date';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import {
  compareConfirmedVisits,
  formatPatientMemory,
  selectPatientMemory,
} from '../../src/domain/patientMemory';
import { processTranscript } from '../../src/domain/process';
import type { AncStage, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

function makeSavedVisit({
  id,
  beneficiaryId,
  stage,
  visitDate,
  savedAt,
  transcript,
  syncStatus = 'queued',
  verified = false,
}: {
  id: string;
  beneficiaryId: string;
  stage?: AncStage;
  visitDate: string;
  savedAt?: string;
  transcript: string;
  syncStatus?: Visit['syncStatus'];
  verified?: boolean;
}): Visit {
  const visitInstant = new Date(`${visitDate}T04:30:00.000Z`);
  const clock = () => new Date(visitInstant);
  const baseBeneficiary = createBeneficiaries(fixedClock).find((item) => item.id === beneficiaryId)!;
  const beneficiary = stage ? { ...baseBeneficiary, ancStage: stage } : baseBeneficiary;
  const draft = createWorkingDraft(beneficiary, { clock, createId: () => id });
  let state = processTranscript(initializeEngine(draft, `session-${id}`), transcript, 'typed').state;
  for (const field of REQUIRED_FIELD_ORDER) {
    state = beginConfirmation(state, field);
    state = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, clock).state;
  }
  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, clock);
  const result = validateForFinalization(state);
  if (!result.ok) {
    throw new Error(`Invalid fixture ${id}: ${result.reasons.map(({ code }) => code).join(', ')}`);
  }
  const resolvedSavedAt = savedAt ?? new Date(visitInstant.getTime() + 60_000).toISOString();
  const savedMs = Date.parse(resolvedSavedAt);
  return {
    ...result.candidate.visit,
    status: 'saved',
    savedAt: resolvedSavedAt,
    syncStatus,
    syncedAt: syncStatus === 'synced' ? new Date(savedMs + 60_000).toISOString() : null,
    verificationStatus: verified ? 'verified' : syncStatus === 'synced' ? 'pending' : 'not_submitted',
    verifiedAt: verified ? new Date(savedMs + 120_000).toISOString() : null,
    verifiedRevision: verified ? 1 : null,
  };
}

describe('P0-01 pure patient memory selector and comparison', () => {
  it('PM-T01: strictly isolates P01 Sunita (Ramesh) and P05 Sunita (Mahesh) despite identical names', () => {
    const p01Visit = makeSavedVisit({
      id: 'v-p01',
      beneficiaryId: 'P01',
      visitDate: '2026-11-10',
      transcript: '6 mahine, BP 130 by 90, pairon mein soojan, IFA de diya, ek hafte baad follow-up.',
    });
    const p05Visit = makeSavedVisit({
      id: 'v-p05',
      beneficiaryId: 'P05',
      visitDate: '2026-11-12',
      transcript: '5 mahine, BP 110 by 70, bukhar hai, TT laga, do hafte baad follow-up.',
    });

    const p01Memory = selectPatientMemory('P01', [p01Visit, p05Visit], '2026-11-27');
    const p05Memory = selectPatientMemory('P05', [p01Visit, p05Visit], '2026-11-27');

    expect(p01Memory.visitCount).toBe(1);
    expect(p01Memory.latest?.visitId).toBe('v-p01');
    expect(p01Memory.latest?.bp).toEqual({ systolic: 130, diastolic: 90 });
    expect(p01Memory.latest?.symptoms).toEqual(['swelling']);
    expect(p01Memory.latest?.medicinesGiven).toEqual(['IFA']);

    expect(p05Memory.visitCount).toBe(1);
    expect(p05Memory.latest?.visitId).toBe('v-p05');
    expect(p05Memory.latest?.bp).toEqual({ systolic: 110, diastolic: 70 });
    expect(p05Memory.latest?.symptoms).toEqual(['fever']);
    expect(p05Memory.latest?.medicinesGiven).toEqual(['TT']);
  });

  it('PM-T02: returns visitCount 0 and honest empty messages for a first-time beneficiary', () => {
    const otherVisit = makeSavedVisit({
      id: 'v-other',
      beneficiaryId: 'P02',
      visitDate: '2026-11-10',
      transcript: '4 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });

    const memory = selectPatientMemory('P01', [otherVisit], '2026-11-27');
    expect(memory.beneficiaryId).toBe('P01');
    expect(memory.visitCount).toBe(0);
    expect(memory.visits).toEqual([]);
    expect(memory.latest).toBeNull();
    expect(memory.bpHistory).toEqual([]);

    const hiText = formatPatientMemory(memory, 'hi');
    const enText = formatPatientMemory(memory, 'en');
    expect(hiText.summary).toContain('कोई पिछली दर्ज मुलाक़ात उपलब्ध नहीं');
    expect(hiText.spokenHindi).toContain('कोई पिछली दर्ज मुलाक़ात नहीं है');
    expect(enText.summary).toContain('No previous saved visits');
    expect(() => selectPatientMemory('P01', [], '2026-02-31')).toThrow(RangeError);
  });

  it('PM-T03: orders chronologically across ANC stages, computes exact BP deltas, and excludes future-dated visits', () => {
    const anc1 = makeSavedVisit({
      id: 'v-b',
      beneficiaryId: 'P01',
      stage: 1,
      visitDate: '2026-09-15',
      savedAt: '2026-09-15T05:00:00.000Z',
      transcript: '4 mahine, BP 110 by 70, ek mahine baad follow-up.',
    });
    const anc2SameDayEarlier = makeSavedVisit({
      id: 'v-z',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-10-20',
      savedAt: '2026-10-20T05:00:00.000Z',
      transcript: '6 mahine, BP 120 by 80, ek mahine baad follow-up.',
    });
    const anc2SameDayLater = makeSavedVisit({
      id: 'v-a',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-10-20',
      savedAt: '2026-10-20T06:00:00.000Z',
      transcript: '6 mahine, BP 125 by 80, ek mahine baad follow-up.',
    });
    const futureVisit = makeSavedVisit({
      id: 'v-future',
      beneficiaryId: 'P01',
      stage: 4,
      visitDate: '2026-12-05',
      transcript: '9 mahine, BP 150 by 100, ek hafte baad follow-up.',
    });
    const currentVisit = makeSavedVisit({
      id: 'v-current',
      beneficiaryId: 'P01',
      stage: 3,
      visitDate: '2026-11-27',
      transcript: '7 mahine, BP 130 by 90, ek hafte baad follow-up.',
    });

    const memory = selectPatientMemory(
      'P01',
      [futureVisit, anc2SameDayLater, anc1, currentVisit, anc2SameDayEarlier],
      '2026-11-27',
      { excludeVisitId: currentVisit.id },
    );

    expect(memory.visits.map((item) => item.visitId)).toEqual(['v-b', 'v-z', 'v-a']);
    expect(memory.bpHistory.map((point) => `${point.ancStage}:${point.systolic}/${point.diastolic}`)).toEqual([
      '1:110/70',
      '2:120/80',
      '2:125/80',
    ]);
    expect(memory.latest?.visitId).toBe('v-a');

    // Exact BP delta: 120/80 -> 130/90 = +10 / +10
    const deltaUp = compareConfirmedVisits(anc2SameDayEarlier, currentVisit);
    expect(deltaUp.bpDelta).toEqual({
      systolicDelta: 10,
      diastolicDelta: 10,
      previous: { systolic: 120, diastolic: 80 },
      current: { systolic: 130, diastolic: 90 },
    });
    expect(deltaUp.bpUnconfirmed).toBe(false);
    expect(formatPatientMemory(memory, 'hi', deltaUp).summary).toContain('+10');

    // Negative / zero delta: 125/80 -> 120/80 = -5 / 0
    const deltaDown = compareConfirmedVisits(anc2SameDayLater, anc2SameDayEarlier);
    expect(deltaDown.bpDelta?.systolicDelta).toBe(-5);
    expect(deltaDown.bpDelta?.diastolicDelta).toBe(0);

    // Same-day beforeSavedAt exclusion
    const sameDayFiltered = selectPatientMemory('P01', [anc2SameDayEarlier, anc2SameDayLater], '2026-10-20', {
      beforeSavedAt: anc2SameDayLater.savedAt,
    });
    expect(sameDayFiltered.visits.map((item) => item.visitId)).toEqual(['v-z']);
  });

  it('PM-T04: excludes working/unconfirmed/invalid records and never marks missing current symptoms as absent', () => {
    const p01 = createBeneficiaries(fixedClock).find(({ id }) => id === 'P01')!;
    const workingDraft = createWorkingDraft(p01, { clock: fixedClock, createId: () => 'v-working' });
    const unconfirmedSaved = makeSavedVisit({
      id: 'v-unconfirmed',
      beneficiaryId: 'P01',
      visitDate: '2026-11-10',
      transcript: '6 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });
    unconfirmedSaved.bp = { ...unconfirmedSaved.bp, state: 'needs_confirmation', confirmedVersion: null, confirmedAt: null };

    const invalidBpSaved = makeSavedVisit({
      id: 'v-invalid-bp',
      beneficiaryId: 'P01',
      visitDate: '2026-11-11',
      transcript: '6 mahine, BP 120 by 80, ek hafte baad follow-up.',
    });
    invalidBpSaved.bp = { ...invalidBpSaved.bp, value: { systolic: 13, diastolic: 90 } };

    const validPrior = makeSavedVisit({
      id: 'v-prior',
      beneficiaryId: 'P01',
      stage: 2,
      visitDate: '2026-11-01',
      transcript: '6 mahine, BP 120 by 80, pairon mein soojan, IFA de diya, ek hafte baad follow-up.',
    });

    const memory = selectPatientMemory(
      'P01',
      [workingDraft, unconfirmedSaved, invalidBpSaved, validPrior],
      '2026-11-27',
    );
    expect(memory.visits.map((item) => item.visitId)).toEqual(['v-prior']);

    // Current working visit with unconfirmed BP and missing symptoms/medicines
    const currentDraft: Visit = {
      ...createWorkingDraft(p01, { clock: fixedClock, createId: () => 'v-curr' }),
      bp: {
        value: { systolic: 130, diastolic: 90 },
        state: 'needs_confirmation',
        source: 'typed',
        evidence: ['BP 130 by 90'],
        version: 1,
        confirmedVersion: null,
        confirmedAt: null,
      },
      followUpDate: {
        value: addCalendarDays('2026-11-27', 7),
        state: 'confirmed',
        source: 'typed',
        evidence: ['ek hafte baad'],
        version: 1,
        confirmedVersion: 1,
        confirmedAt: '2026-11-27T04:31:00.000Z',
      },
    };

    const comparison = compareConfirmedVisits(validPrior, currentDraft);
    expect(comparison.bpDelta).toBeNull();
    expect(comparison.bpUnconfirmed).toBe(true);
    expect(comparison.symptoms).toEqual({
      status: 'prior_only_current_unknown',
      previous: ['swelling'],
      current: null,
      added: [],
      absentInCurrent: [],
    });
    expect(comparison.medicinesGiven).toEqual({
      status: 'prior_only_current_unknown',
      previous: ['IFA'],
      current: null,
      added: [],
      absentInCurrent: [],
    });

    // Explicit absence (confirmed []) differs from missing (unknown)
    const explicitAbsent = makeSavedVisit({
      id: 'v-explicit-none',
      beneficiaryId: 'P01',
      stage: 3,
      visitDate: '2026-11-27',
      transcript: '7 mahine, BP 130 by 90, koi soojan nahi hai, IFA nahi diya, ek hafte baad follow-up.',
    });
    const absentComparison = compareConfirmedVisits(validPrior, explicitAbsent);
    expect(absentComparison.symptoms.status).toBe('both_established');
    expect(absentComparison.symptoms.current).toEqual([]);
    expect(absentComparison.symptoms.absentInCurrent).toEqual(['swelling']);
    expect(absentComparison.medicinesGiven.status).toBe('both_established');
    expect(absentComparison.medicinesGiven.current).toEqual([]);
    expect(absentComparison.medicinesGiven.absentInCurrent).toEqual(['IFA']);
  });

  it('PM-T05/T06: deduplicates synced representations and rejects conflicting duplicate payloads', () => {
    const queued = makeSavedVisit({
      id: 'v-dup',
      beneficiaryId: 'P01',
      visitDate: '2026-11-10',
      transcript: '6 mahine, BP 120 by 80, ek hafte baad follow-up.',
      syncStatus: 'queued',
    });
    const verified = {
      ...queued,
      syncStatus: 'synced' as const,
      syncedAt: '2026-11-10T04:35:00.000Z',
      verificationStatus: 'verified' as const,
      verifiedAt: '2026-11-10T04:40:00.000Z',
      verifiedRevision: 1,
    };

    const deduped = selectPatientMemory('P01', [queued, verified], '2026-11-27');
    expect(deduped.visitCount).toBe(1);
    expect(deduped.latest?.verificationStatus).toBe('verified');

    const conflicted = { ...queued, bp: { ...queued.bp, value: { systolic: 140, diastolic: 90 } } };
    expect(selectPatientMemory('P01', [queued, conflicted], '2026-11-27').visitCount).toBe(0);
  });
});
