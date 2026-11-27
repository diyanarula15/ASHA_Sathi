import type { Clock } from '../domain/clock';

/** 27 November 2026, 10:00 IST. Each call returns a fresh Date instance. */
export const fixedClock: Clock = () => new Date('2026-11-27T04:30:00.000Z');
