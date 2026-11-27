import { describe, expect, it } from 'vitest';
import { validateBP, validateMonths, validateFollowUpDate, validateOptionalList } from '../../src/domain/validation';

describe('Phase 2 validators — U06–U09, U17–U18, U21', () => {
  it.each([
    { systolic: 70, diastolic: 40 },
    { systolic: 250, diastolic: 150 },
    { systolic: 130, diastolic: 90 },
  ])('U07: accepts inclusive bounds without treating them as clinical normality: %j', (value) => {
    expect(validateBP(value)).toEqual({ valid: true, errors: [] });
  });

  it.each([
    { systolic: 13, diastolic: 90 }, { systolic: 69, diastolic: 40 },
    { systolic: 251, diastolic: 90 }, { systolic: 120, diastolic: 39 },
    { systolic: 200, diastolic: 151 }, { systolic: 90, diastolic: 130 },
    { systolic: 90, diastolic: 90 }, { systolic: 120.5, diastolic: 80 },
    { systolic: 120, diastolic: 80.5 }, { systolic: NaN, diastolic: 80 },
    { systolic: Infinity, diastolic: 80 }, { systolic: 120, diastolic: -Infinity },
    { systolic: '130', diastolic: 90 }, { systolic: 130 }, {}, null, undefined,
  ])('U06/U08/U09: rejects invalid pairs unchanged: %j', (value) => {
    const before = structuredClone(value);
    expect(validateBP(value).valid).toBe(false);
    expect(validateBP(value).errors.length).toBeGreaterThan(0);
    expect(value).toEqual(before);
  });

  it.each([1, 10])('U18: accepts integer months %s', (value) => expect(validateMonths(value).valid).toBe(true));
  it.each([0, 11, 7.5, -1, NaN, Infinity, '7', null, undefined])('U17: rejects unsupported months %s', (value) => {
    expect(validateMonths(value).valid).toBe(false);
  });

  it('U20/U21: uses strict date-only values, rejects past/invalid rollover, and permits same-day follow-up', () => {
    for (const value of ['2026-11-27', '2026-12-04', '2027-01-01']) {
      expect(validateFollowUpDate(value, '2026-11-27').valid).toBe(true);
    }
    for (const value of ['2026-11-26', '2027-02-31', '2026-13-01', '2026-00-01', '2026-11-27T00:00:00Z', '27/11/2026', null]) {
      expect(validateFollowUpDate(value, '2026-11-27').valid).toBe(false);
    }
    expect(validateFollowUpDate('2026-12-04', 'invalid').valid).toBe(false);
    expect(validateFollowUpDate('2028-02-29', '2028-02-28').valid).toBe(true);
  });

  it('I22: validates explicit absence separately from unknown and disallows unknown fabricated concepts', () => {
    expect(validateOptionalList('symptoms', []).valid).toBe(true);
    expect(validateOptionalList('symptoms', null).valid).toBe(false);
    expect(validateOptionalList('symptoms', ['headache', 'bleeding']).valid).toBe(true);
    expect(validateOptionalList('symptoms', ['diagnosis']).valid).toBe(false);
    expect(validateOptionalList('symptoms', ['headache', 'headache']).valid).toBe(false);
    expect(validateOptionalList('medicinesGiven', ['IFA', 'TT']).valid).toBe(true);
    expect(validateOptionalList('medicinesGiven', ['arbitrary medicine']).valid).toBe(false);
  });
});
