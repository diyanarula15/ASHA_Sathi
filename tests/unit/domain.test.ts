import { describe, expect, it, vi } from 'vitest';
import { dateInTimeZone } from '../../src/domain/clock';
import { createWorkingDraft } from '../../src/domain/draft';
import type { Beneficiary, Field } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';
import {
  INVALID_TRANSCRIPT,
  MULTIPLE_REVIEW_TRANSCRIPT,
  NORMAL_TRANSCRIPT,
  PRIMARY_TRANSCRIPT,
} from '../../src/fixtures/transcripts';

function beneficiary(id: string): Beneficiary {
  const selected = createBeneficiaries(fixedClock).find((item) => item.id === id);
  if (!selected) throw new Error(`Missing fixture ${id}`);
  return selected;
}

describe('synthetic due list (FND-04–07 / FR-01)', () => {
  it('contains exactly the eight stable, unique ANC IDs and all four stages', () => {
    const records = createBeneficiaries(fixedClock);
    expect(records.map(({ id }) => id)).toEqual([
      'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08',
    ]);
    expect(new Set(records.map(({ id }) => id)).size).toBe(8);
    expect(new Set(records.map(({ ancStage }) => ancStage))).toEqual(new Set([1, 2, 3, 4]));
    expect(records.every(({ visitType }) => visitType === 'ANC')).toBe(true);
    expect(new Set(records.map(({ householdLabel }) => householdLabel)).size).toBe(8);
    expect(records.every(({ householdLabel }) => householdLabel.length > 0)).toBe(true);
  });

  it('distinguishes the two Sunita records by selected ID, husband and household', () => {
    const records = createBeneficiaries(fixedClock);
    expect(records.filter(({ name }) => name === 'सुनीता देवी')).toHaveLength(2);
    expect(beneficiary('P01')).toMatchObject({
      name: 'सुनीता देवी', husbandName: 'रमेश', householdLabel: '12',
    });
    expect(beneficiary('P05')).toMatchObject({
      name: 'सुनीता देवी', husbandName: 'महेश', householdLabel: '27',
    });
    expect(Object.isFrozen(beneficiary('P01'))).toBe(true);
  });

  it('derives deterministic, varied due dates from the injected IST calendar', () => {
    const clock = vi.fn(fixedClock);
    const records = createBeneficiaries(clock);
    expect(clock).toHaveBeenCalledTimes(1);
    expect(records.map(({ dueDate }) => dueDate)).toEqual([
      '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-26',
      '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-04',
    ]);
    expect(createBeneficiaries(fixedClock)).toEqual(records);
  });

  it('handles UTC/IST midnight and calendar month/year rollover without host-timezone dependence', () => {
    const records = createBeneficiaries(() => new Date('2026-12-31T20:00:00.000Z'));
    expect(records[0]?.dueDate).toBe('2027-01-01');
    expect(records[3]?.dueDate).toBe('2026-12-31');
    expect(records[7]?.dueDate).toBe('2027-01-08');
    const leap = createBeneficiaries(() => new Date('2028-02-28T20:00:00.000Z'));
    expect(leap[0]?.dueDate).toBe('2028-02-29');
    expect(leap[1]?.dueDate).toBe('2028-03-01');
  });
});

describe('working draft initialization (FND-08–10 / FR-02, FR-17 foundation)', () => {
  it('takes immutable identity, visit type and stage from the selected beneficiary', () => {
    const selected = beneficiary('P05');
    const clock = vi.fn(fixedClock);
    const draft = createWorkingDraft(selected, { clock, createId: () => 'draft-test-05' });
    expect(clock).toHaveBeenCalledTimes(1);
    expect(draft).toMatchObject({
      id: 'draft-test-05', revision: 1, beneficiaryId: 'P05', visitType: 'ANC',
      ancStage: selected.ancStage, visitDate: '2026-11-27',
      createdAt: '2026-11-27T04:30:00.000Z', savedAt: null,
      status: 'working', syncStatus: 'not_queued', verificationStatus: 'not_submitted',
      syncedAt: null, verifiedAt: null, verifiedRevision: null,
      flags: [], ruleVersion: '', notes: '', transcript: '',
    });
  });

  it('creates a unique draft visit ID for each new start, including the same beneficiary', () => {
    const selected = beneficiary('P01');
    const ids = Array.from({ length: 40 }, () => createWorkingDraft(selected, { clock: fixedClock }).id);
    expect(new Set(ids).size).toBe(40);
    expect(ids.every((id) => /^[0-9a-f-]{36}$/i.test(id))).toBe(true);
  });

  it('initializes every field as unknown, unconfirmed and without invented evidence', () => {
    const draft = createWorkingDraft(beneficiary('P01'), { clock: fixedClock });
    const fields = [draft.bp, draft.monthsPregnant, draft.followUpDate, draft.symptoms, draft.medicinesGiven];
    for (const field of fields) {
      expect(field).toEqual({
        value: null, state: 'missing', source: null, evidence: [], version: 0,
        confirmedVersion: null, confirmedAt: null,
      });
    }
    expect(draft.bp.evidence).not.toBe(draft.symptoms.evidence);
  });

  it('isolates patient content, evidence, optional fields and flags across new drafts', () => {
    const first = createWorkingDraft(beneficiary('P01'), { clock: fixedClock });
    first.bp.value = { systolic: 130, diastolic: 90 };
    first.bp.state = 'needs_confirmation';
    first.bp.version = 1;
    first.bp.evidence.push('BP 130 by 90');
    first.transcript = 'Sunita Mahesh, BP 130 by 90';
    first.notes = 'First patient only';
    first.symptoms.value = ['soojan'];
    first.flags.push({ code: 'TEST_ONLY', reason: 'Isolation test', evidence: ['test'] });

    const second = createWorkingDraft(beneficiary('P05'), { clock: fixedClock });
    expect(first.beneficiaryId).toBe('P01');
    expect(second.beneficiaryId).toBe('P05');
    expect(second.id).not.toBe(first.id);
    expect(second.bp.value).toBeNull();
    expect(second.bp.evidence).toEqual([]);
    expect(second.bp.version).toBe(0);
    expect(second.bp.confirmedVersion).toBeNull();
    expect(second.transcript).toBe('');
    expect(second.notes).toBe('');
    expect(second.symptoms.value).toBeNull();
    expect(second.flags).toEqual([]);
    expect(second.bp).not.toBe(first.bp);
    expect(second.bp.evidence).not.toBe(first.bp.evidence);
    expect(second.flags).not.toBe(first.flags);
  });

  it('keeps unknown optional information distinct from an explicitly reported absence', () => {
    const draft = createWorkingDraft(beneficiary('P01'), { clock: fixedClock });
    const explicitAbsence: Field<string[]> = {
      value: [], state: 'needs_confirmation', source: 'typed', evidence: ['कोई लक्षण नहीं'],
      version: 1, confirmedVersion: null, confirmedAt: null,
    };
    expect(draft.symptoms.value).toBeNull();
    expect(explicitAbsence.value).toEqual([]);
    expect(draft.symptoms).not.toEqual(explicitAbsence);
  });

  it('uses the IST visit date while retaining the UTC creation instant', () => {
    const draft = createWorkingDraft(beneficiary('P01'), {
      clock: () => new Date('2026-11-26T19:00:00.000Z'),
    });
    expect(draft.visitDate).toBe('2026-11-27');
    expect(draft.createdAt).toBe('2026-11-26T19:00:00.000Z');
  });
});

describe('clock and approved text fixtures', () => {
  it('supports an injected timezone and rejects invalid instants', () => {
    const instant = new Date('2026-11-26T19:00:00.000Z');
    expect(dateInTimeZone(instant)).toBe('2026-11-27');
    expect(dateInTimeZone(instant, 'UTC')).toBe('2026-11-26');
    expect(() => dateInTimeZone(new Date('invalid'))).toThrow(RangeError);
    expect(fixedClock()).not.toBe(fixedClock());
  });

  it('preserves the submitted 130/90 sample and all three companion transcripts exactly', () => {
    expect(PRIMARY_TRANSCRIPT).toBe('Saat mahine, BP 130 by 90, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.');
    expect(NORMAL_TRANSCRIPT).toBe('Saat mahine, BP 120 by 80, pairon mein halki soojan, IFA de diya, ek hafte baad follow-up.');
    expect(MULTIPLE_REVIEW_TRANSCRIPT).toBe('BP 150 by 100, sir dard.');
    expect(INVALID_TRANSCRIPT).toBe('BP 13 by 90.');
  });
});
