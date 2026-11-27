import { systemClock, type Clock } from '../../domain/clock';
import { freezeClone, getRecordFingerprint, type FinalizationCandidate } from '../../domain/confirmation';
import { isUTCInstant } from '../../domain/date';
import type { OptionalField } from '../../domain/engineContracts';
import { evaluateFinalReview } from '../../domain/rules';
import type { Visit } from '../../domain/types';
import type { SessionReceipt } from '../../features/visit-workflow/contracts';
import { createBeneficiaries } from '../../fixtures/beneficiaries';
import type {
  LocalVisitRepository, PersistedSnapshot, PersistenceErrorCode, PersistenceResult,
} from './contracts';
import { isPersistedSnapshot, sameImmutableVisit } from './schema';

export const STORAGE_KEY = 'asha-sathi:v1';

type LocalRepositoryOptions = {
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  clock?: Clock;
};

const SUCCESS = { ok: true } as const;
const failure = (code: PersistenceErrorCode) => ({ ok: false, code } as const);

function seedSnapshot(clock: Clock): PersistedSnapshot {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(clock),
    workingDraft: null,
    savedVisits: [],
    outbox: [],
    remoteVisits: [],
    consent: 'unknown',
    settings: { simulatedOffline: false },
  };
}

function sameWorkingIdentity(left: Visit, right: Visit): boolean {
  return left.id === right.id && left.beneficiaryId === right.beneficiaryId && left.ancStage === right.ancStage
    && left.visitType === right.visitType && left.revision === right.revision
    && left.visitDate === right.visitDate && left.createdAt === right.createdAt;
}

function sourceRecord(visit: Visit): Visit {
  return {
    ...visit, status: 'working', savedAt: null, syncStatus: 'not_queued', syncedAt: null,
    verificationStatus: 'not_submitted', verifiedAt: null, verifiedRevision: null,
  };
}

function matchesFinalizedDraft(draft: Visit, candidate: FinalizationCandidate): boolean {
  // Final acknowledgment keeps optional confirmation in memory until save. A retry can
  // carry the original confirmation time, which the domain gate has already validated.
  const confirmOptional = (name: OptionalField): Visit[OptionalField] => {
    const field = draft[name];
    if (field.state !== 'needs_confirmation') return field;
    return {
      ...field, state: 'confirmed', confirmedVersion: field.version,
      confirmedAt: candidate.visit[name].confirmedAt,
    };
  };
  const expected: Visit = {
    ...draft, symptoms: confirmOptional('symptoms'), medicinesGiven: confirmOptional('medicinesGiven'),
  };
  return getRecordFingerprint(expected) === getRecordFingerprint(candidate.visit);
}

function storageReceipt(visit: Visit, sessionId: string): SessionReceipt {
  return freezeClone({ visit, sessionId, finalizedAt: visit.savedAt!, storage: 'localStorage' });
}

function permittedSyncTransition(previous: Visit, next: Visit): boolean {
  if (!sameImmutableVisit(previous, next)) return false;
  if (previous.syncStatus === next.syncStatus) {
    return previous.syncedAt === next.syncedAt && previous.verificationStatus === next.verificationStatus
      && previous.verifiedAt === next.verifiedAt && previous.verifiedRevision === next.verifiedRevision;
  }
  switch (previous.syncStatus) {
    case 'queued': return next.syncStatus === 'syncing';
    case 'failed': return next.syncStatus === 'queued' || next.syncStatus === 'syncing';
    case 'syncing':
      return next.syncStatus === 'queued' || next.syncStatus === 'failed'
        || (next.syncStatus === 'synced' && next.verificationStatus === 'pending');
    default: return false;
  }
}

function onlySyncChanges(previous: PersistedSnapshot, next: PersistedSnapshot): boolean {
  if (JSON.stringify(next.beneficiaries) !== JSON.stringify(previous.beneficiaries)
    || JSON.stringify(next.workingDraft) !== JSON.stringify(previous.workingDraft)
    || next.consent !== previous.consent || next.settings.simulatedOffline !== previous.settings.simulatedOffline
    || next.savedVisits.length !== previous.savedVisits.length) return false;
  const previousById = new Map(previous.savedVisits.map((visit) => [visit.id, visit]));
  const attemptsById = new Map(previous.outbox.map(({ visitId, attempts }) => [visitId, attempts]));
  return next.savedVisits.every((visit) => {
    const prior = previousById.get(visit.id);
    return prior !== undefined && permittedSyncTransition(prior, visit);
  }) && next.outbox.every(({ visitId, attempts }) => attempts >= (attemptsById.get(visitId) ?? 0));
}

export function createLocalVisitRepository({ storage, clock = systemClock }: LocalRepositoryOptions = {}): LocalVisitRepository {
  const store = () => storage ?? globalThis.localStorage;
  const listeners = new Set<() => void>();
  let snapshot: PersistedSnapshot | null = null;
  let recoveryError: PersistenceErrorCode | null = null;
  let generation = 0;
  let writing = false;

  function notify(): void {
    for (const listener of listeners) {
      try { listener(); }
      catch { /* An observer cannot reverse a completed storage write. */ }
    }
  }

  /** The only code path that publishes a new snapshot after writing the entire value. */
  function write(next: PersistedSnapshot, validateChange?: (committed: PersistedSnapshot) => boolean): PersistenceResult {
    const committed = freezeClone(next);
    if (!isPersistedSnapshot(committed) || (validateChange && !validateChange(committed))) return failure('INVALID_SNAPSHOT');
    try { store().setItem(STORAGE_KEY, JSON.stringify(committed)); }
    catch { return failure('STORAGE_WRITE_FAILED'); }
    snapshot = committed;
    recoveryError = null;
    return SUCCESS;
  }

  function initialize(): void {
    let raw: string | null;
    try { raw = store().getItem(STORAGE_KEY); }
    catch { recoveryError = 'STORAGE_UNAVAILABLE'; return; }
    if (raw === null) {
      try {
        const result = write(seedSnapshot(clock));
        if (!result.ok) recoveryError = result.code;
      } catch { recoveryError = 'INVALID_SNAPSHOT'; }
      return;
    }

    let parsed: unknown;
    try { parsed = JSON.parse(raw); }
    catch { recoveryError = 'CORRUPT_SNAPSHOT'; return; }
    if (parsed && typeof parsed === 'object' && 'schemaVersion' in parsed && parsed.schemaVersion !== 1) {
      recoveryError = 'UNSUPPORTED_SCHEMA_VERSION';
      return;
    }
    if (!isPersistedSnapshot(parsed)) { recoveryError = 'CORRUPT_SNAPSHOT'; return; }

    if (parsed.savedVisits.some((visit) => visit.syncStatus === 'syncing')) {
      const result = write({
        ...parsed,
        savedVisits: parsed.savedVisits.map((visit) => visit.syncStatus === 'syncing'
          ? { ...visit, syncStatus: 'queued' } : visit),
      });
      if (!result.ok) {
        // Keep the valid stored snapshot readable (never hide saved visits behind reset); the
        // interrupted 'syncing' items are requeued by the next successful load or an explicit retry.
        recoveryError = result.code;
        snapshot = freezeClone(parsed);
      }
    } else {
      snapshot = freezeClone(parsed);
    }
  }

  function commit(
    update: (current: PersistedSnapshot) => PersistedSnapshot,
    validateChange?: (previous: PersistedSnapshot, next: PersistedSnapshot) => boolean,
    expectedGeneration = generation,
  ): PersistenceResult {
    if (expectedGeneration !== generation) return failure('STALE_GENERATION');
    if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
    if (writing) return failure('INVALID_SNAPSHOT');
    const previous = snapshot;
    let result: PersistenceResult;
    writing = true;
    try {
      const next = update(previous);
      if (next === previous) return SUCCESS;
      result = write(next, validateChange && ((committed) => validateChange(previous, committed)));
    } catch { return failure('INVALID_SNAPSHOT'); }
    finally { writing = false; }
    if (result.ok) notify();
    return result;
  }

  function reset(): PersistenceResult {
    if (writing) return failure('INVALID_SNAPSHOT');
    generation += 1;
    let result: PersistenceResult;
    writing = true;
    try { result = write(seedSnapshot(clock)); }
    catch { return failure('INVALID_SNAPSHOT'); }
    finally { writing = false; }
    if (result.ok) notify();
    return result;
  }

  initialize();

  return {
    getSnapshot: () => snapshot,
    getRecoveryError: () => recoveryError,
    getGeneration: () => generation,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    transaction(update, expectedGeneration) { return commit(update, onlySyncChanges, expectedGeneration); },
    saveDraft(draft) {
      if (!draft?.visit) return failure('INVALID_SNAPSHOT');
      const current = snapshot?.workingDraft;
      if ((current && !sameWorkingIdentity(current.visit, draft.visit))
        || snapshot?.savedVisits.some(({ id }) => id === draft.visit.id)) return failure('DRAFT_CONFLICT');
      return commit((state) => ({ ...state, workingDraft: draft }));
    },
    discard(draftId) {
      return commit((state) => state.workingDraft?.visit.id === draftId ? { ...state, workingDraft: null } : state);
    },
    updatePreferences(preferences) {
      return commit((state) => {
        const consent = preferences.consent ?? state.consent;
        const simulatedOffline = preferences.simulatedOffline ?? state.settings.simulatedOffline;
        if (consent === state.consent && simulatedOffline === state.settings.simulatedOffline) return state;
        return { ...state, consent, settings: { simulatedOffline } };
      });
    },
    reset,
    clear() { reset(); },
    get(id) {
      const visit = snapshot?.savedVisits.find((record) => record.id === id);
      // A history lookup has no active confirmation session.
      return visit ? storageReceipt(visit, '') : null;
    },
    count() { return snapshot?.savedVisits.length ?? 0; },
    async accept(candidate) {
      if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
      const expectedGeneration = generation;
      try {
        const current = freezeClone<FinalizationCandidate>(candidate);
        const review = evaluateFinalReview(current);
        const existing = snapshot.savedVisits.find(({ id }) => id === current.visit.id);
        if (existing) {
          if (getRecordFingerprint(sourceRecord(existing)) !== getRecordFingerprint(current.visit)) {
            return { ok: false, code: 'RECORD_CONFLICT' };
          }
          return { ok: true, receipt: storageReceipt(existing, current.sessionId), duplicate: true };
        }

        const savedAt = clock().toISOString();
        if (!isUTCInstant(savedAt) || Date.parse(savedAt) < Date.parse(current.acknowledgement.acknowledgedAt)) {
          return { ok: false, code: 'INVALID_TIME' };
        }
        const draft = snapshot.workingDraft;
        if (draft?.visit.id === current.visit.id && !matchesFinalizedDraft(draft.visit, current)) return failure('DRAFT_CONFLICT');

        const visit: Visit = {
          ...current.visit, savedAt, status: 'saved', syncStatus: 'queued', flags: review.flags, ruleVersion: review.ruleVersion,
        };
        const result = commit((state) => ({
          ...state,
          savedVisits: [...state.savedVisits, visit],
          outbox: [...state.outbox, { visitId: visit.id, revision: visit.revision, attempts: 0, lastError: null }],
          workingDraft: state.workingDraft?.visit.id === visit.id ? null : state.workingDraft,
        }), undefined, expectedGeneration);
        return result.ok ? { ok: true, receipt: storageReceipt(visit, current.sessionId), duplicate: false } : result;
      } catch { return { ok: false, code: 'INVALID_CANDIDATE' }; }
    },
  };
}
