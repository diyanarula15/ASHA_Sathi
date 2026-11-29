import { systemClock, type Clock } from '../../domain/clock';
import { freezeClone, getRecordFingerprint, type FinalizationCandidate } from '../../domain/confirmation';
import { isISODate, isUTCInstant } from '../../domain/date';
import { REQUIRED_FIELD_ORDER, type OptionalField } from '../../domain/engineContracts';
import { followUpTaskId } from '../../domain/followUpPlanner';
import { evaluateFinalReview } from '../../domain/rules';
import type { CorrectionField, CorrectionRequest, FollowUpCompletion, RevisionLink, Visit } from '../../domain/types';
import { validateClinicalField } from '../../domain/validation';
import { createBeneficiaries } from '../../fixtures/beneficiaries';
import type {
  LocalVisitRepository, PersistedSnapshot, PersistenceErrorCode, PersistenceResult,
  RequestCorrectionResult, VerifyVisitResult,
} from './contracts';
import {
  EMPTY_VOCABULARY_STATE, getVerificationFingerprint, isCanonicalPersistedSnapshot,
  isLegacyPersistedSnapshotV1, isPersistedSnapshot, isWorkingDraft, MAX_VOCABULARY_ENTRIES_PER_SCOPE,
  migrateLegacySnapshotToCanonical, sameEncounterIdentity, sameImmutableVisit, sameSyncedVisit,
} from './schema';

export const STORAGE_KEY = 'asha-sathi:v1';

const ALLOWLISTED_CORRECTION_FIELDS: readonly CorrectionField[] = [
  'bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven', 'notes',
];

type LocalRepositoryOptions = {
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  clock?: Clock;
};

const SUCCESS = { ok: true } as const;
const failure = (code: PersistenceErrorCode) => ({ ok: false, code } as const);

function seedSnapshot(clock: Clock): Required<PersistedSnapshot> {
  return {
    schemaVersion: 1,
    beneficiaries: createBeneficiaries(clock),
    workingDraft: null,
    savedVisits: [],
    outbox: [],
    remoteVisits: [],
    consent: 'unknown',
    settings: { simulatedOffline: false },
    revisionHistory: [],
    revisionLinks: [],
    correctionRequests: [],
    followUpCompletions: [],
    vocabulary: EMPTY_VOCABULARY_STATE,
  };
}

function canonicalValueKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValueKey).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalValueKey(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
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

function storageReceipt(visit: Visit, sessionId: string) {
  return freezeClone({ visit, sessionId, finalizedAt: visit.savedAt!, storage: 'localStorage' as const });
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
    || next.savedVisits.length !== previous.savedVisits.length
    || JSON.stringify(next.revisionHistory ?? []) !== JSON.stringify(previous.revisionHistory ?? [])
    || JSON.stringify(next.revisionLinks ?? []) !== JSON.stringify(previous.revisionLinks ?? [])
    || JSON.stringify(next.followUpCompletions ?? []) !== JSON.stringify(previous.followUpCompletions ?? [])
    || JSON.stringify(next.vocabulary ?? EMPTY_VOCABULARY_STATE) !== JSON.stringify(previous.vocabulary ?? EMPTY_VOCABULARY_STATE)) {
    return false;
  }
  const previousById = new Map(previous.savedVisits.map((visit) => [visit.id, visit]));
  const attemptsById = new Map(previous.outbox.map(({ visitId, revision, attempts }) => [`${visitId}:${revision}`, attempts]));
  const savedValid = next.savedVisits.every((visit) => {
    const prior = previousById.get(visit.id);
    return prior !== undefined && permittedSyncTransition(prior, visit);
  });
  if (!savedValid) return false;
  const outboxValid = next.outbox.every(({ visitId, revision, attempts }) =>
    attempts >= (attemptsById.get(`${visitId}:${revision}`) ?? 0));
  if (!outboxValid) return false;

  const prevReqById = new Map((previous.correctionRequests ?? []).map((req) => [req.id, req]));
  const nextReqs = next.correctionRequests ?? [];
  if (nextReqs.length !== prevReqById.size) return false;
  for (const req of nextReqs) {
    const prev = prevReqById.get(req.id);
    if (!prev || prev.visitId !== req.visitId || prev.targetRevision !== req.targetRevision
      || prev.targetFingerprint !== req.targetFingerprint || prev.reason !== req.reason
      || prev.createdAt !== req.createdAt || JSON.stringify(prev.fields) !== JSON.stringify(req.fields)
      || prev.replacementRevision !== req.replacementRevision) return false;
    if (prev.deliveredToLocal && !req.deliveredToLocal) return false;
    if (prev.status !== req.status && !(prev.status === 'resubmitted_locally' && req.status === 'resolved_after_sync')) {
      return false;
    }
  }
  const prevRemoteById = new Map(previous.remoteVisits.map((visit) => [visit.id, visit]));
  const nextSavedById = new Map(next.savedVisits.map((visit) => [visit.id, visit]));
  if (next.remoteVisits.length < previous.remoteVisits.length) return false;
  for (const copy of next.remoteVisits) {
    const prevRemote = prevRemoteById.get(copy.id);
    const nextSaved = nextSavedById.get(copy.id);
    if (nextSaved?.syncStatus === 'synced') {
      if (!sameSyncedVisit(copy, nextSaved)) return false;
    } else if (!prevRemote || !sameSyncedVisit(copy, prevRemote)) {
      return false;
    }
  }
  return true;
}

export function createLocalVisitRepository({ storage, clock = systemClock }: LocalRepositoryOptions = {}): LocalVisitRepository {
  const store = () => storage ?? globalThis.localStorage;
  const listeners = new Set<() => void>();
  let snapshot: Required<PersistedSnapshot> | null = null;
  let recoveryError: PersistenceErrorCode | null = null;
  let generation = 0;
  let writing = false;
  let lastStoredRaw: string | null = null;

  function notify(): void {
    for (const listener of listeners) {
      try { listener(); }
      catch { /* An observer cannot reverse a completed storage write. */ }
    }
  }

  /** The only code path that publishes a new snapshot after writing the entire value. */
  function write(
    next: PersistedSnapshot,
    validateChange?: (committed: Required<PersistedSnapshot>) => boolean,
    explicitReset = false,
  ): PersistenceResult {
    const canonical = migrateLegacySnapshotToCanonical(next);
    const committed = freezeClone(canonical);
    if (!isCanonicalPersistedSnapshot(committed) || (validateChange && !validateChange(committed))) {
      return failure('INVALID_SNAPSHOT');
    }
    try {
      // Refuse a blind overwrite of a snapshot this instance has never loaded.
      // This is a fail-closed guard, not cross-tab synchronization or merging.
      if (!explicitReset && store().getItem(STORAGE_KEY) !== lastStoredRaw) {
        recoveryError = 'STORAGE_CHANGED';
        return failure('STORAGE_CHANGED');
      }
      const raw = JSON.stringify(committed);
      store().setItem(STORAGE_KEY, raw);
      lastStoredRaw = raw;
    }
    catch { return failure('STORAGE_WRITE_FAILED'); }
    snapshot = committed;
    recoveryError = null;
    return SUCCESS;
  }

  function initialize(): void {
    let raw: string | null;
    try { raw = store().getItem(STORAGE_KEY); }
    catch { recoveryError = 'STORAGE_UNAVAILABLE'; return; }
    lastStoredRaw = raw;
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

    const isLegacy = isLegacyPersistedSnapshotV1(parsed);
    const isCanonical = !isLegacy && isCanonicalPersistedSnapshot(parsed);
    if (!isLegacy && !isCanonical) {
      recoveryError = 'CORRUPT_SNAPSHOT';
      return;
    }

    const upgraded = isLegacy
      ? migrateLegacySnapshotToCanonical(parsed as PersistedSnapshot)
      : (parsed as Required<PersistedSnapshot>);
    const hasInterruptedSync = upgraded.savedVisits.some((visit) => visit.syncStatus === 'syncing');
    const repaired = hasInterruptedSync
      ? {
        ...upgraded,
        savedVisits: upgraded.savedVisits.map((visit) => visit.syncStatus === 'syncing'
          ? { ...visit, syncStatus: 'queued' as const } : visit),
      }
      : upgraded;

    if (isLegacy || hasInterruptedSync) {
      const result = write(repaired);
      if (!result.ok) {
        // Preserve readable data even if upgrade/requeue write fails on init.
        recoveryError = result.code;
        snapshot = freezeClone(repaired);
      }
    } else {
      snapshot = freezeClone(repaired);
    }
  }

  function checkStorageFresh(): PersistenceErrorCode | null {
    try {
      if (store().getItem(STORAGE_KEY) !== lastStoredRaw) {
        recoveryError = 'STORAGE_CHANGED';
        return 'STORAGE_CHANGED';
      }
      return null;
    } catch {
      return 'STORAGE_UNAVAILABLE';
    }
  }

  function commit(
    update: (current: Required<PersistedSnapshot>) => PersistedSnapshot,
    validateChange?: (previous: Required<PersistedSnapshot>, next: Required<PersistedSnapshot>) => boolean,
    expectedGeneration = generation,
  ): PersistenceResult {
    if (expectedGeneration !== generation) return failure('STALE_GENERATION');
    if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
    if (writing) return failure('INVALID_SNAPSHOT');
    const drift = checkStorageFresh();
    if (drift) return failure(drift);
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
    let result: PersistenceResult;
    writing = true;
    try { result = write(seedSnapshot(clock), undefined, true); }
    catch { return failure('INVALID_SNAPSHOT'); }
    finally { writing = false; }
    generation += 1;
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
      if (!draft?.visit || !snapshot) return failure(snapshot ? 'INVALID_SNAPSHOT' : (recoveryError ?? 'STORAGE_UNAVAILABLE'));
      if (writing) return failure('INVALID_SNAPSHOT');
      const drift = checkStorageFresh();
      if (drift) return failure(drift);
      const current = snapshot.workingDraft;
      if (current && !sameWorkingIdentity(current.visit, draft.visit)) return failure('DRAFT_CONFLICT');
      const beneficiary = snapshot.beneficiaries.find(({ id }) => id === draft.visit.beneficiaryId);
      if (!beneficiary || beneficiary.ancStage !== draft.visit.ancStage) return failure('INVALID_SNAPSHOT');
      if (draft.correction) {
        const saved = snapshot.savedVisits.find(({ id }) => id === draft.visit.id);
        const openReq = snapshot.correctionRequests.find(
          (req) => req.id === draft.correction!.requestId && req.visitId === draft.visit.id
            && req.status === 'requested' && req.deliveredToLocal,
        );
        if (!saved || saved.revision !== draft.correction.targetRevision
          || draft.visit.revision !== saved.revision + 1
          || !sameEncounterIdentity(saved, draft.visit)
          || !openReq) {
          return failure('DRAFT_CONFLICT');
        }
      } else {
        if (draft.visit.revision !== 1 || snapshot.savedVisits.some(({ id }) => id === draft.visit.id)) {
          return failure('DRAFT_CONFLICT');
        }
      }
      if (draft.followUpTask) {
        const source = snapshot.savedVisits.find((item) => item.id === draft.followUpTask!.sourceVisitId);
        if (!source || source.id === draft.visit.id || source.beneficiaryId !== draft.visit.beneficiaryId) {
          return failure('INVALID_SNAPSHOT');
        }
      }
      const frozenDraft = freezeClone(draft);
      if (!isWorkingDraft(frozenDraft)) return failure('INVALID_SNAPSHOT');
      const nextSnapshot = Object.freeze({ ...snapshot, workingDraft: frozenDraft });
      writing = true;
      try {
        if (store().getItem(STORAGE_KEY) !== lastStoredRaw) {
          recoveryError = 'STORAGE_CHANGED';
          return failure('STORAGE_CHANGED');
        }
        const raw = JSON.stringify(nextSnapshot);
        store().setItem(STORAGE_KEY, raw);
        lastStoredRaw = raw;
      } catch {
        return failure('STORAGE_WRITE_FAILED');
      } finally {
        writing = false;
      }
      snapshot = nextSnapshot;
      recoveryError = null;
      notify();
      return SUCCESS;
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
    verifyVisit(request): VerifyVisitResult {
      try {
        if (!request || typeof request.visitId !== 'string' || !request.visitId.trim()
          || !Number.isSafeInteger(request.revision) || request.revision < 1
          || !Number.isSafeInteger(request.expectedGeneration)
          || request.expectedGeneration < 0 || typeof request.expectedFingerprint !== 'string'
          || !request.expectedFingerprint) return { ok: false, code: 'INVALID_VERIFICATION_REQUEST' };
        const { visitId, revision, expectedGeneration, expectedFingerprint } = request;
        if (expectedGeneration !== generation) return failure('STALE_GENERATION');
        if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
        if (!isPersistedSnapshot(snapshot)) return failure('INVALID_SNAPSHOT');
        const local = snapshot.savedVisits.find(({ id }) => id === visitId);
        const remote = snapshot.remoteVisits.find(({ id }) => id === visitId);
        if (!local) return { ok: false, code: 'VISIT_NOT_FOUND' };
        if (local.revision !== revision || (remote && remote.revision !== revision)) return { ok: false, code: 'RECORD_MISMATCH' };
        if (!remote || local.syncStatus !== 'synced' || remote.syncStatus !== 'synced'
          || !['pending', 'verified'].includes(local.verificationStatus)
          || !['pending', 'verified'].includes(remote.verificationStatus)) return { ok: false, code: 'VISIT_NOT_SYNCED' };
        if (!sameImmutableVisit(local, remote) || getVerificationFingerprint(local) !== expectedFingerprint
          || getVerificationFingerprint(remote) !== expectedFingerprint) return { ok: false, code: 'RECORD_MISMATCH' };
        const openCorrection = snapshot.correctionRequests.some(
          (req) => req.visitId === visitId && req.status !== 'resolved_after_sync',
        );
        if (openCorrection) return { ok: false, code: 'CORRECTION_OPEN' };
        if (local.verificationStatus === 'verified') {
          const drift = checkStorageFresh();
          if (drift) return failure(drift);
          return { ok: true, visit: local, duplicate: true };
        }
        const now = clock();
        if (!Number.isFinite(now.getTime()) || now.getTime() < Date.parse(local.syncedAt!)) {
          return { ok: false, code: 'INVALID_VERIFICATION_TIME' };
        }
        const verifiedAt = now.toISOString();
        if (!isUTCInstant(verifiedAt)) return { ok: false, code: 'INVALID_VERIFICATION_TIME' };
        const visit: Visit = { ...local, verificationStatus: 'verified', verifiedAt, verifiedRevision: revision };
        const result = commit((state) => ({
          ...state,
          savedVisits: state.savedVisits.map((record) => record.id === visitId ? visit : record),
          remoteVisits: state.remoteVisits.map((record) => record.id === visitId ? visit : record),
        }), undefined, expectedGeneration);
        return result.ok ? { ok: true, visit: freezeClone(visit), duplicate: false } : result;
      } catch { return { ok: false, code: 'INVALID_VERIFICATION_REQUEST' }; }
    },
    requestCorrection(input): RequestCorrectionResult {
      try {
        if (!input || typeof input.visitId !== 'string' || !input.visitId.trim()
          || !typeof input.requestId || typeof input.requestId !== 'string' || !input.requestId.trim()
          || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1
          || !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 0
          || typeof input.expectedFingerprint !== 'string' || !input.expectedFingerprint
          || typeof input.reason !== 'string' || !input.reason.trim()
          || !Array.isArray(input.fields) || input.fields.length === 0
          || input.fields.some((f) => !ALLOWLISTED_CORRECTION_FIELDS.includes(f))
          || new Set(input.fields).size !== input.fields.length) {
          return { ok: false, code: 'INVALID_CORRECTION_REQUEST' };
        }
        const { visitId, expectedRevision, expectedFingerprint, expectedGeneration, requestId, fields } = input;
        const reason = input.reason.trim();
        if (expectedGeneration !== generation) return failure('STALE_GENERATION');
        if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
        if (!isCanonicalPersistedSnapshot(snapshot)) return failure('INVALID_SNAPSHOT');

        const local = snapshot.savedVisits.find(({ id }) => id === visitId);
        const remote = snapshot.remoteVisits.find(({ id }) => id === visitId);
        if (!local) return { ok: false, code: 'VISIT_NOT_FOUND' };
        if (!remote || remote.syncStatus !== 'synced') return { ok: false, code: 'VISIT_NOT_SYNCED' };
        if (remote.revision !== expectedRevision || getVerificationFingerprint(remote) !== expectedFingerprint) {
          return { ok: false, code: 'RECORD_MISMATCH' };
        }
        if (remote.verificationStatus === 'verified') return { ok: false, code: 'VISIT_ALREADY_VERIFIED' };

        const existingOpen = snapshot.correctionRequests.find(
          (req) => req.visitId === visitId && req.status !== 'resolved_after_sync',
        );
        if (existingOpen) {
          const sameFields = JSON.stringify([...existingOpen.fields].sort()) === JSON.stringify([...fields].sort());
          if (existingOpen.id === requestId && existingOpen.targetRevision === expectedRevision
            && existingOpen.targetFingerprint === expectedFingerprint
            && existingOpen.reason === reason && sameFields) {
            const drift = checkStorageFresh();
            if (drift) return failure(drift);
            return { ok: true, request: existingOpen, duplicate: true };
          }
          return { ok: false, code: 'CORRECTION_ALREADY_OPEN' };
        }
        if (local.revision !== expectedRevision || local.syncStatus !== 'synced' || !sameImmutableVisit(local, remote)) {
          return { ok: false, code: 'RECORD_MISMATCH' };
        }

        const now = clock();
        if (!Number.isFinite(now.getTime()) || now.getTime() < Date.parse(remote.syncedAt!)) {
          return { ok: false, code: 'INVALID_CORRECTION_TIME' };
        }
        const createdAt = now.toISOString();
        if (!isUTCInstant(createdAt)) return { ok: false, code: 'INVALID_CORRECTION_TIME' };

        const browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
        const delivered = !snapshot.settings.simulatedOffline && browserOnline;
        const request: CorrectionRequest = freezeClone({
          id: requestId.trim(),
          visitId,
          targetRevision: expectedRevision,
          targetFingerprint: expectedFingerprint,
          fields: [...fields],
          reason,
          createdAt,
          deliveredToLocal: delivered,
          deliveredAt: delivered ? createdAt : null,
          status: 'requested',
          replacementRevision: null,
        });
        const result = commit((state) => ({
          ...state,
          correctionRequests: [...state.correctionRequests, request],
        }), undefined, expectedGeneration);
        return result.ok ? { ok: true, request, duplicate: false } : result;
      } catch { return { ok: false, code: 'INVALID_CORRECTION_REQUEST' }; }
    },
    deliverCorrectionRequests(): PersistenceResult {
      return commit((state) => {
        const browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
        if (state.settings.simulatedOffline || !browserOnline) return state;
        const undelivered = state.correctionRequests.some((req) => !req.deliveredToLocal);
        if (!undelivered) return state;
        const now = clock().toISOString();
        if (!isUTCInstant(now)) return state;
        return {
          ...state,
          correctionRequests: state.correctionRequests.map((req) => !req.deliveredToLocal
            ? {
              ...req,
              deliveredToLocal: true,
              deliveredAt: Date.parse(now) >= Date.parse(req.createdAt) ? now : req.createdAt,
            }
            : req),
        };
      });
    },
    async commitCorrection(input) {
      if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
      const expectedGeneration = input.expectedGeneration;
      if (expectedGeneration !== generation) return failure('STALE_GENERATION');
      try {
        const current = freezeClone<FinalizationCandidate>(input.candidate);
        const review = evaluateFinalReview(current);
        const request = snapshot.correctionRequests.find(
          (req) => req.id === input.requestId && req.visitId === current.visit.id
            && req.targetRevision === input.targetRevision,
        );
        if (!request) return { ok: false, code: 'INVALID_CORRECTION_REQUEST' };

        const existingSaved = snapshot.savedVisits.find(({ id }) => id === current.visit.id);
        if (!existingSaved) return { ok: false, code: 'VISIT_NOT_FOUND' };

        // Idempotency: exact repeat submission of already committed replacement revision
        if (request.status === 'resubmitted_locally' && existingSaved.revision === input.targetRevision + 1
          && current.visit.revision === existingSaved.revision) {
          if (getRecordFingerprint(sourceRecord(existingSaved)) !== getRecordFingerprint(current.visit)) {
            return { ok: false, code: 'RECORD_CONFLICT' };
          }
          const drift = checkStorageFresh();
          if (drift) return failure(drift);
          return { ok: true, receipt: storageReceipt(existingSaved, current.sessionId), duplicate: true };
        }

        if (request.status !== 'requested' || !request.deliveredToLocal
          || existingSaved.revision !== input.targetRevision
          || current.visit.revision !== input.targetRevision + 1
          || !sameEncounterIdentity(existingSaved, current.visit)) {
          return { ok: false, code: 'RECORD_CONFLICT' };
        }

        const draft = snapshot.workingDraft;
        if (!draft || !draft.correction || draft.correction.requestId !== request.id
          || draft.correction.targetRevision !== request.targetRevision
          || !sameWorkingIdentity(draft.visit, current.visit)
          || !matchesFinalizedDraft(draft.visit, current)) {
          return failure('DRAFT_CONFLICT');
        }

        const savedAt = clock().toISOString();
        if (!isUTCInstant(savedAt) || Date.parse(savedAt) < Date.parse(current.acknowledgement.acknowledgedAt)
          || Date.parse(savedAt) < Date.parse(request.createdAt)) {
          return { ok: false, code: 'INVALID_TIME' };
        }

        // Verify all requested fields have valid resolutions and changed fields incremented version.
        if (!Array.isArray(input.resolutions) || input.resolutions.length === 0) {
          return { ok: false, code: 'CORRECTION_RESOLUTION_REQUIRED' };
        }
        const resMap = new Map(input.resolutions.map((res) => [res.field, res]));
        for (const reqField of request.fields) {
          const res = resMap.get(reqField);
          if (!res || !res.explanation.trim() || !isUTCInstant(res.resolvedAt)) {
            return { ok: false, code: 'CORRECTION_RESOLUTION_REQUIRED' };
          }
          if (reqField === 'notes') {
            if (current.visit.notes !== existingSaved.notes && res.kind !== 'edited') {
              return { ok: false, code: 'CORRECTION_RESOLUTION_REQUIRED' };
            }
          } else {
            const nextField = current.visit[reqField];
            const prevField = existingSaved[reqField];
            const valueChanged = canonicalValueKey(nextField.value) !== canonicalValueKey(prevField.value);
            if (valueChanged && res.kind !== 'edited') {
              return { ok: false, code: 'CORRECTION_RESOLUTION_REQUIRED' };
            }
            if (REQUIRED_FIELD_ORDER.includes(reqField as typeof REQUIRED_FIELD_ORDER[number])) {
              if (res.kind === 'kept_unknown' || nextField.state !== 'confirmed' || nextField.value === null
                || !validateClinicalField(reqField, nextField.value, current.visit.visitDate).valid) {
                return { ok: false, code: 'INVALID_CANDIDATE' };
              }
            }
          }
        }

        const nextVisit: Visit = {
          ...current.visit,
          savedAt,
          status: 'saved',
          syncStatus: 'queued',
          syncedAt: null,
          verificationStatus: 'not_submitted',
          verifiedAt: null,
          verifiedRevision: null,
          flags: review.flags,
          ruleVersion: review.ruleVersion,
        };
        const link: RevisionLink = {
          visitId: nextVisit.id,
          revision: nextVisit.revision,
          previousRevision: existingSaved.revision,
          correctionRequestId: request.id,
          revisedAt: savedAt,
          resolutions: input.resolutions,
        };
        const result = commit((state) => ({
          ...state,
          revisionHistory: [...state.revisionHistory, existingSaved],
          revisionLinks: [...state.revisionLinks, link],
          savedVisits: state.savedVisits.map((record) => record.id === nextVisit.id ? nextVisit : record),
          outbox: [
            ...state.outbox.filter((item) => item.visitId !== nextVisit.id),
            { visitId: nextVisit.id, revision: nextVisit.revision, attempts: 0, lastError: null },
          ],
          correctionRequests: state.correctionRequests.map((req) => req.id === request.id
            ? { ...req, status: 'resubmitted_locally', replacementRevision: nextVisit.revision }
            : req),
          workingDraft: state.workingDraft?.visit.id === nextVisit.id ? null : state.workingDraft,
        }), undefined, expectedGeneration);
        return result.ok ? { ok: true, receipt: storageReceipt(nextVisit, current.sessionId), duplicate: false } : result;
      } catch { return { ok: false, code: 'INVALID_CANDIDATE' }; }
    },
    updateVocabulary(scopeId, entries, expectedVersion) {
      if (!snapshot) return failure(recoveryError ?? 'STORAGE_UNAVAILABLE');
      if (typeof scopeId !== 'string' || !scopeId.trim() || !Array.isArray(entries) || entries.length > MAX_VOCABULARY_ENTRIES_PER_SCOPE) {
        return failure('VOCABULARY_INVALID');
      }
      if (expectedVersion !== undefined && snapshot.vocabulary.version !== expectedVersion) {
        return failure('STALE_GENERATION');
      }
      return commit((state) => ({
        ...state,
        vocabulary: {
          version: state.vocabulary.version + 1,
          scopes: {
            ...state.vocabulary.scopes,
            [scopeId.trim()]: entries,
          },
        },
      }));
    },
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
          const drift = checkStorageFresh();
          if (drift) return failure(drift);
          return { ok: true, receipt: storageReceipt(existing, current.sessionId), duplicate: true };
        }

        const savedAt = clock().toISOString();
        if (!isUTCInstant(savedAt) || Date.parse(savedAt) < Date.parse(current.acknowledgement.acknowledgedAt)) {
          return { ok: false, code: 'INVALID_TIME' };
        }
        const draft = snapshot.workingDraft;
        if (!draft || draft.correction || !sameWorkingIdentity(draft.visit, current.visit)
          || !matchesFinalizedDraft(draft.visit, current)) return failure('DRAFT_CONFLICT');

        let nextCompletion: FollowUpCompletion | null = null;
        if (draft.followUpTask) {
          const link = draft.followUpTask;
          if (link.taskId !== followUpTaskId(link.sourceVisitId)) {
            return { ok: false, code: 'FOLLOW_UP_LINK_STALE' };
          }
          if (snapshot.followUpCompletions.some((item) => item.taskId === link.taskId || item.sourceVisitId === link.sourceVisitId)) {
            return { ok: false, code: 'FOLLOW_UP_ALREADY_COMPLETED' };
          }
          const sourceVisit = snapshot.savedVisits.find((item) => item.id === link.sourceVisitId);
          if (!sourceVisit
            || sourceVisit.id === current.visit.id
            || sourceVisit.beneficiaryId !== current.visit.beneficiaryId
            || sourceVisit.revision !== link.sourceRevision
            || sourceVisit.followUpDate.state !== 'confirmed'
            || sourceVisit.followUpDate.confirmedVersion !== sourceVisit.followUpDate.version
            || sourceVisit.followUpDate.value !== link.dueDate
            || !isISODate(link.dueDate)
            || !validateClinicalField('followUpDate', link.dueDate, sourceVisit.visitDate).valid) {
            return { ok: false, code: 'FOLLOW_UP_LINK_STALE' };
          }
          nextCompletion = {
            taskId: link.taskId,
            sourceVisitId: link.sourceVisitId,
            sourceRevisionAtCompletion: sourceVisit.revision,
            dueDateAtCompletion: link.dueDate,
            completedByVisitId: current.visit.id,
            completedAt: savedAt,
          };
        }

        const visit: Visit = {
          ...current.visit, savedAt, status: 'saved', syncStatus: 'queued', flags: review.flags, ruleVersion: review.ruleVersion,
        };
        const result = commit((state) => ({
          ...state,
          savedVisits: [...state.savedVisits, visit],
          outbox: [...state.outbox, { visitId: visit.id, revision: visit.revision, attempts: 0, lastError: null }],
          followUpCompletions: nextCompletion
            ? [...state.followUpCompletions, nextCompletion]
            : state.followUpCompletions,
          workingDraft: state.workingDraft?.visit.id === visit.id ? null : state.workingDraft,
        }), undefined, expectedGeneration);
        return result.ok ? { ok: true, receipt: storageReceipt(visit, current.sessionId), duplicate: false } : result;
      } catch { return { ok: false, code: 'INVALID_CANDIDATE' }; }
    },
  };
}
