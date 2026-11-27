import { describe, expect, it } from 'vitest';
import { createWorkingDraft } from '../../src/domain/draft';
import { REQUIRED_FIELD_ORDER } from '../../src/domain/engineContracts';
import {
  acknowledgeFinalReview, beginConfirmation, initializeEngine,
  respondToConfirmation, validateForFinalization, type EngineState,
} from '../../src/domain/confirmation';
import { formatBPReadback, formatDateReadback } from '../../src/domain/language/numberToWords';
import { prepareRecordFinalization, processTranscript, processTargetedAnswer } from '../../src/domain/process';
import { selectMonthlyClaims } from '../../src/domain/claims';
import type { Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import { PRIMARY_TRANSCRIPT, NORMAL_TRANSCRIPT, MULTIPLE_REVIEW_TRANSCRIPT, INVALID_TRANSCRIPT } from '../../src/fixtures/transcripts';

function initial(patientId = 'P01', session = `session-${patientId}`): EngineState {
  const beneficiary = createBeneficiaries(fixedClock).find(({ id }) => id === patientId)!;
  return initializeEngine(createWorkingDraft(beneficiary, {
    clock: fixedClock, createId: () => `working-${patientId}`,
  }), session);
}

function confirmRequired(state: EngineState): EngineState {
  let current = state;
  for (const field of REQUIRED_FIELD_ORDER) {
    current = beginConfirmation(current, field);
    expect(current.activePrompt).not.toBeNull();
    const response = respondToConfirmation(current, {
      ...current.activePrompt!, response: 'हाँ',
    }, fixedClock);
    expect(response.outcome).toBe('confirmed');
    current = response.state;
  }
  return current;
}

function acknowledge(state: EngineState): EngineState {
  return acknowledgeFinalReview(state, {
    identity: true, record: true, optional: true, notes: true,
  }, fixedClock);
}

/** Synthetic repository inputs only; this helper performs no real save or synchronization. */
function savedRecord(patientId: string): Visit {
  const prepared = prepareRecordFinalization(acknowledge(confirmRequired(
    processTranscript(initial(patientId), PRIMARY_TRANSCRIPT, 'sample').state,
  )));
  if (!prepared.ok) throw new Error('Expected validated synthetic fixture');
  return {
    ...prepared.candidate.visit,
    status: 'saved', savedAt: '2026-11-27T04:31:00.000Z', syncStatus: 'queued',
  };
}

function synced(visit: Visit, verified = false): Visit {
  return {
    ...visit, syncStatus: 'synced', syncedAt: '2026-11-27T04:32:00.000Z',
    verificationStatus: verified ? 'verified' : 'pending',
    verifiedAt: verified ? '2026-11-27T04:33:00.000Z' : null,
    verifiedRevision: verified ? 1 : null,
  };
}

describe('Phase 2 actual domain pipeline (U01–U28 and domain parts of I03/I04/I09/I22)', () => {
  it('U01: extracts the original sample, reads BP in Hindi and requires confirmations before final flags', () => {
    const original = initial();
    const result = processTranscript(original, PRIMARY_TRANSCRIPT, 'sample');
    const { visit } = result.state;
    expect(visit).toMatchObject({
      id: 'working-P01', beneficiaryId: 'P01', visitType: 'ANC', ancStage: 3,
      status: 'working', savedAt: null, syncStatus: 'not_queued', verificationStatus: 'not_submitted',
      bp: { value: { systolic: 130, diastolic: 90 }, state: 'needs_confirmation' },
      monthsPregnant: { value: 7, state: 'needs_confirmation' },
      followUpDate: { value: '2026-12-04', state: 'needs_confirmation' },
      symptoms: { value: ['swelling'] }, medicinesGiven: { value: ['IFA'] },
    });
    expect(result.review.mode).toBe('provisional');
    expect(result.review.flags.map(({ code }) => code)).toEqual(['BP_REVIEW']);
    expect(visit.flags).toEqual([]);
    expect(formatBPReadback(visit.bp.value!)).toBe('एक सौ तीस बाय नब्बे');
    expect(formatDateReadback(visit.followUpDate.value!)).not.toMatch(/[0-9०-९]/u);
    expect(validateForFinalization(result.state).ok).toBe(false);

    const ready = acknowledge(confirmRequired(result.state));
    const final = prepareRecordFinalization(ready);
    expect(final.ok).toBe(true);
    if (!final.ok) throw new Error('Expected a validated working candidate');
    expect(final.candidate.visit.flags.map(({ code }) => code)).toEqual(['BP_REVIEW']);
    expect(final.candidate.visit.ruleVersion).toBe('demo-anc-v1');
    expect(final.candidate.visit.status).toBe('working');
    expect(final.candidate.visit.savedAt).toBeNull();
    expect(final.candidate.visit.syncStatus).toBe('not_queued');
    expect(original.visit.bp.value).toBeNull();
  });

  it('U01b: uses the same engine for 120/80 and never invents a reassuring verdict', () => {
    const result = processTranscript(initial(), NORMAL_TRANSCRIPT, 'typed');
    expect(result.state.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });
    expect(result.review.flags).toEqual([]);
    const ready = prepareRecordFinalization(acknowledge(confirmRequired(result.state)));
    expect(ready.ok).toBe(true);
    if (ready.ok) expect(ready.candidate.visit.flags).toEqual([]);
  });

  it('U05/I09: reports every reason but cannot finalize missing months/date', () => {
    const result = processTranscript(initial(), MULTIPLE_REVIEW_TRANSCRIPT, 'sample');
    expect(result.review.flags.map(({ code }) => code)).toEqual(['BP_REVIEW', 'BP_WITH_SYMPTOMS']);
    const final = prepareRecordFinalization(acknowledge(result.state));
    expect(final.ok).toBe(false);
    if (!final.ok) expect(final.reasons.length).toBeGreaterThan(0);
  });

  it('U06/I09: direct finalization rejects 13/90 even after user acknowledgment', () => {
    const result = processTranscript(initial(), INVALID_TRANSCRIPT, 'typed');
    expect(result.state.visit.bp.value).toEqual({ systolic: 13, diastolic: 90 });
    expect(result.state.visit.bp.state).toBe('invalid');
    expect(prepareRecordFinalization(acknowledge(result.state)).ok).toBe(false);
  });

  it('I03/I04: targeted editing invalidates exact BP confirmation, preserves months and rejects stale yes', () => {
    let state = beginConfirmation(processTranscript(initial(), PRIMARY_TRANSCRIPT, 'typed').state, 'bp');
    const oldPrompt = state.activePrompt!;
    state = confirmRequired(state);
    const previousMonths = state.visit.monthsPregnant;
    const corrected = processTargetedAnswer(state, 'bp', '150 by 100', 'keypad');
    expect(corrected.state.visit.bp.value).toEqual({ systolic: 150, diastolic: 100 });
    expect(corrected.state.visit.bp.state).toBe('needs_confirmation');
    expect(corrected.state.visit.bp.confirmedVersion).toBeNull();
    expect(corrected.state.visit.monthsPregnant).toEqual(previousMonths);
    const stale = respondToConfirmation(corrected.state, { ...oldPrompt, response: 'haan' }, fixedClock);
    expect(stale.outcome).toBe('ignored');
    expect(prepareRecordFinalization(acknowledge(stale.state)).ok).toBe(false);
  });

  it('U24: patient-looking words cannot change the selected immutable patient or ANC stage', () => {
    const result = processTranscript(initial(), `Sunita Mahesh P05 ANC-4, ${PRIMARY_TRANSCRIPT}`, 'typed');
    expect(result.state.visit.beneficiaryId).toBe('P01');
    expect(result.state.visit.ancStage).toBe(3);
    expect(result.state.visit.id).toBe('working-P01');
    expect(result.parsed).not.toHaveProperty('beneficiaryId');
    expect(result.parsed).not.toHaveProperty('id');
    expect(result.parsed.notes).toContain('P05');
  });

  it('U25: repeated identical inputs are deterministic and original evidence survives normalization', () => {
    const transcript = '  सात महीने, बीपी १३०/९०। एक हफ्ते बाद follow-up. अनजाना शब्द 42  ';
    const left = processTranscript(initial(), transcript, 'typed');
    const right = processTranscript(initial(), transcript, 'typed');
    expect(left).toEqual(right);
    expect(left.parsed.transcript).toBe(transcript);
    expect(left.parsed.notes).toContain('अनजाना शब्द 42');
    for (const span of left.parsed.evidenceSpans) {
      expect(transcript.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it('I22: mixed positive/negative symptom facts resolve per concept: bleeding absent, headache present, field not ambiguous', () => {
    const result = processTranscript(initial(), `${PRIMARY_TRANSCRIPT} bleeding nahi hai, sir dard hai.`, 'typed');
    const { symptoms } = result.state.visit;
    expect(symptoms.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ concept: 'bleeding', status: 'absent' }),
      expect.objectContaining({ concept: 'headache', status: 'present' }),
    ]));
    expect(symptoms.findings?.find(({ concept }) => concept === 'bleeding')?.evidence.join(' ')).toContain('bleeding nahi hai');
    expect(symptoms.state).toBe('needs_confirmation');
    expect(symptoms.value).toEqual(expect.arrayContaining(['headache']));
    expect(symptoms.value).not.toContain('bleeding');
    expect(prepareRecordFinalization(acknowledge(confirmRequired(result.state))).ok).toBe(true);
  });
});

describe('I17: actual engine candidates feed pure monthly projections without a repository', () => {
  it('groups all four assigned stages and separates local, pending and current verified counts', () => {
    const records = [savedRecord('P02'), synced(savedRecord('P03')), synced(savedRecord('P01'), true),
      { ...savedRecord('P04'), syncStatus: 'failed' as const }];
    const result = selectMonthlyClaims([...records, initial('P05').visit,
      { ...savedRecord('P06'), visitDate: '2026-10-31' }], '2026-11');
    expect(result.totals).toEqual({ recorded: 4, localQueued: 2, syncedPending: 1, verified: 1, claimReady: 1, amount: null });
    for (const stage of [1, 2, 3, 4] as const) {
      expect(result.byStage[stage].recorded).toBe(1);
      expect(result.byStage[stage].amount).toBeNull();
    }
  });

  it('deduplicates repeated progression snapshots independently of input order and isolates month boundaries', () => {
    const local = savedRecord('P01');
    const pending = synced(local);
    const verified = synced(local, true);
    const snapshots = [pending, verified, local, verified, pending];
    const expected = selectMonthlyClaims([verified], '2026-11');
    expect(selectMonthlyClaims(snapshots, '2026-11')).toEqual(expected);
    expect(selectMonthlyClaims([...snapshots].reverse(), '2026-11')).toEqual(expected);
    const december = { ...verified, visitDate: '2026-12-01' };
    expect(selectMonthlyClaims([december], '2026-11').totals.recorded).toBe(0);
    expect(selectMonthlyClaims([december], '2026-12').totals.claimReady).toBe(1);
  });

  it('never counts stale verification or conflicting patient representations as claim-ready', () => {
    const verified = synced(savedRecord('P01'), true);
    expect(selectMonthlyClaims([{ ...verified, verifiedRevision: 2 }], '2026-11').totals.claimReady).toBe(0);
    expect(selectMonthlyClaims([{ ...verified, verifiedAt: null }], '2026-11').totals.claimReady).toBe(0);
    const conflict = selectMonthlyClaims([verified, { ...verified, beneficiaryId: 'P05' }], '2026-11');
    expect(conflict.totals.recorded).toBe(0);
    expect(conflict.excludedVisitIds).toContain(verified.id);
  });
});
