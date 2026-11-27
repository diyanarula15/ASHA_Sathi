import { getRecordFingerprint, freezeClone, type FinalizationCandidate } from '../../domain/confirmation';
import { systemClock, type Clock } from '../../domain/clock';
import { isUTCInstant } from '../../domain/date';
import { evaluateFinalReview } from '../../domain/rules';
import type { SessionReceipt, TemporaryVisitRepository } from '../../features/visit-workflow/contracts';

type Options = {
  clock?: Clock;
  /** Deterministic failure injection for tests; not exposed as a product control. */
  shouldFail?: () => boolean;
};

/** Session memory only: no saved visit, localStorage, outbox or simulated remote. */
export function createInMemoryVisitRepository({ clock = systemClock, shouldFail }: Options = {}): TemporaryVisitRepository {
  const records = new Map<string, SessionReceipt>();
  return {
    async accept(candidate: FinalizationCandidate) {
      try {
        const review = evaluateFinalReview(candidate);
        const visit = freezeClone({ ...candidate.visit, flags: review.flags, ruleVersion: review.ruleVersion });
        const existing = records.get(visit.id);
        if (existing) {
          if (existing.sessionId !== candidate.sessionId
            || getRecordFingerprint(existing.visit) !== getRecordFingerprint(visit)) {
            return { ok: false, code: 'RECORD_CONFLICT' };
          }
          return { ok: true, receipt: existing, duplicate: true };
        }
        if (shouldFail?.()) return { ok: false, code: 'REPOSITORY_FAILED' };
        const finalizedAt = clock().toISOString();
        if (!isUTCInstant(finalizedAt)
          || Date.parse(finalizedAt) < Date.parse(candidate.acknowledgement.acknowledgedAt)) {
          return { ok: false, code: 'INVALID_TIME' };
        }
        const receipt: SessionReceipt = freezeClone({
          visit, sessionId: candidate.sessionId, finalizedAt, storage: 'memory',
        });
        records.set(visit.id, receipt);
        return { ok: true, receipt, duplicate: false };
      } catch {
        return { ok: false, code: 'INVALID_CANDIDATE' };
      }
    },
    get(id) { return records.get(id) ?? null; },
    count() { return records.size; },
    clear() { records.clear(); },
    discard(draftId: string) { records.delete(draftId); },
  };
}
