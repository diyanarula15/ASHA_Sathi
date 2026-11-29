import type {
  Beneficiary, CorrectionDraftMeta, CorrectionField, CorrectionRequest, FieldResolution,
  FollowUpCompletion, FollowUpDraftLink, OutboxItem, PersistedVocabularyState,
  RevisionLink, Source, Visit, VocabularyEntry,
} from '../../domain/types';
import type { FinalizationCandidate } from '../../domain/confirmation';
import type { RepositoryResult, TemporaryVisitRepository, VoiceConsent } from '../../features/visit-workflow/contracts';

export type PersistedWorkingDraft = Readonly<{
  visit: Visit;
  transcriptInput: string;
  submittedTranscript: string;
  inputMode: Source;
  step: 'capture' | 'review';
  updatedAt: string;
  correction?: CorrectionDraftMeta;
  followUpTask?: FollowUpDraftLink;
}>;

export type PersistedSettings = Readonly<{ simulatedOffline: boolean }>;

export type PersistedSnapshot = Readonly<{
  schemaVersion: 1;
  beneficiaries: readonly Beneficiary[];
  workingDraft: PersistedWorkingDraft | null;
  savedVisits: readonly Visit[];
  outbox: readonly OutboxItem[];
  remoteVisits: readonly Visit[];
  consent: VoiceConsent;
  settings: PersistedSettings;
  revisionHistory?: readonly Visit[];
  revisionLinks?: readonly RevisionLink[];
  correctionRequests?: readonly CorrectionRequest[];
  followUpCompletions?: readonly FollowUpCompletion[];
  vocabulary?: PersistedVocabularyState;
}>;

export type PersistencePreferences = Readonly<{
  consent?: VoiceConsent;
  simulatedOffline?: boolean;
}>;

export type PersistenceErrorCode =
  | 'STORAGE_UNAVAILABLE' | 'CORRUPT_SNAPSHOT' | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'STORAGE_WRITE_FAILED' | 'STORAGE_CHANGED' | 'INVALID_SNAPSHOT' | 'STALE_GENERATION' | 'DRAFT_CONFLICT'
  | 'FOLLOW_UP_LINK_STALE' | 'FOLLOW_UP_ALREADY_COMPLETED'
  | 'VOCABULARY_CONFLICT' | 'VOCABULARY_INVALID';

export type PersistenceResult = { ok: true } | { ok: false; code: PersistenceErrorCode };

export type VerifyVisitRequest = Readonly<{
  visitId: string;
  revision: number;
  expectedGeneration: number;
  expectedFingerprint: string;
}>;

export type VerificationErrorCode = PersistenceErrorCode
  | 'INVALID_VERIFICATION_REQUEST' | 'VISIT_NOT_FOUND' | 'VISIT_NOT_SYNCED'
  | 'RECORD_MISMATCH' | 'INVALID_VERIFICATION_TIME' | 'CORRECTION_OPEN';

export type VerifyVisitResult =
  | { ok: true; visit: Visit; duplicate: boolean }
  | { ok: false; code: VerificationErrorCode };

export type RequestCorrectionInput = Readonly<{
  visitId: string;
  expectedRevision: number;
  expectedFingerprint: string;
  expectedGeneration: number;
  requestId: string;
  fields: readonly CorrectionField[];
  reason: string;
}>;

export type CorrectionErrorCode = PersistenceErrorCode
  | 'INVALID_CORRECTION_REQUEST' | 'VISIT_NOT_FOUND' | 'VISIT_NOT_SYNCED'
  | 'RECORD_MISMATCH' | 'VISIT_ALREADY_VERIFIED' | 'CORRECTION_ALREADY_OPEN'
  | 'INVALID_CORRECTION_TIME';

export type RequestCorrectionResult =
  | { ok: true; request: CorrectionRequest; duplicate: boolean }
  | { ok: false; code: CorrectionErrorCode };

export type CommitCorrectionInput = Readonly<{
  requestId: string;
  targetRevision: number;
  expectedGeneration: number;
  candidate: FinalizationCandidate;
  resolutions: readonly FieldResolution[];
}>;

export interface LocalVisitRepository extends TemporaryVisitRepository {
  getSnapshot(): PersistedSnapshot | null;
  getRecoveryError(): PersistenceErrorCode | null;
  getGeneration(): number;
  subscribe(listener: () => void): () => void;
  /** Atomically updates synchronization state. Clinical content and saved identities are immutable. */
  transaction(update: (snapshot: PersistedSnapshot) => PersistedSnapshot, expectedGeneration?: number): PersistenceResult;
  saveDraft(draft: PersistedWorkingDraft): PersistenceResult;
  discard(draftId: string): PersistenceResult;
  updatePreferences(preferences: PersistencePreferences): PersistenceResult;
  reset(): PersistenceResult;
  /** Administrative review of exactly the opened, synchronized revision (blocked while a correction is open). */
  verifyVisit(request: VerifyVisitRequest): VerifyVisitResult;
  /** ANM requests explicit clarification/correction on a synced pending revision. */
  requestCorrection(input: RequestCorrectionInput): RequestCorrectionResult;
  /** Delivers queued remote correction requests to the local ASHA view when online/synced. */
  deliverCorrectionRequests(): PersistenceResult;
  /** Atomically commits a revised logical encounter, archives prior revision, and queues outbox. */
  commitCorrection(input: CommitCorrectionInput): Promise<RepositoryResult>;
  /** Saves approved vocabulary entries for a single demo profile scope atomically. */
  updateVocabulary(
    scopeId: string,
    entries: readonly VocabularyEntry[],
    expectedVersion?: number,
  ): PersistenceResult;
}
