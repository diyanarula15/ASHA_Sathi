import { describe, expect, it } from 'vitest';
import { addCalendarDays, isISODate, isUTCInstant } from '../../src/domain/date';

describe('strict date-only arithmetic and UTC timestamps', () => {
  it('rejects invalid dates and silent calendar rollover (U21)', () => {
    for (const value of ['2026-02-31', '2026-02-29', '2026-13-01', '2026-00-12',
      '2026-11-00', '2026-11-31', '27/11/2026', '2026-1-01', '0000-01-01', null, 20261127]) {
      expect(isISODate(value), String(value)).toBe(false);
    }
    for (const value of ['2026-11-27', '2028-02-29', '0001-01-01', '9999-12-31']) {
      expect(isISODate(value), value).toBe(true);
    }
  });

  it('resolves calendar offsets across months, years and leap days without local time (U20)', () => {
    expect(addCalendarDays('2026-11-27', 7)).toBe('2026-12-04');
    expect(addCalendarDays('2026-12-29', 7)).toBe('2027-01-05');
    expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addCalendarDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addCalendarDays('2026-02-31', 1)).toBeNull();
    expect(addCalendarDays('2026-11-27', 1.5)).toBeNull();
    expect(addCalendarDays('2026-11-27', Infinity)).toBeNull();
    expect(addCalendarDays('9999-12-31', 1)).toBeNull();
    expect(addCalendarDays('0001-01-01', -1)).toBeNull();
  });

  it('accepts real UTC instants while rejecting date-only, offsets and overflowing times', () => {
    for (const value of ['2026-11-27T04:30:00.000Z', '2026-11-27T04:30:00Z',
      '2026-11-27T04:30:00.1Z', '2026-11-27T04:30:00.12Z']) {
      expect(isUTCInstant(value), value).toBe(true);
    }
    for (const value of ['2026-11-27', '2026-11-27T10:00:00+05:30', '2026-02-31T00:00:00Z',
      '2026-11-27T24:00:00Z', '2026-11-27T04:60:00Z', '2026-11-27T04:30:60Z', '', null]) {
      expect(isUTCInstant(value), String(value)).toBe(false);
    }
  });
});
