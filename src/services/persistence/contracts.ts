import type { Beneficiary, OutboxItem, Source, Visit } from '../../domain/types';
import type { TemporaryVisitRepository, VoiceConsent } from '../../features/visit-workflow/contracts';

export type PersistedWorkingDraft = Readonly<{
  visit: Visit;
  transcriptInput: string;
  submittedTranscript: string;
  inputMode: Source;
  step: 'capture' | 'review';
  updatedAt: string;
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
}>;

export type PersistencePreferences = Readonly<{
  consent?: VoiceConsent;
  simulatedOffline?: boolean;
}>;

export type PersistenceErrorCode =
  | 'STORAGE_UNAVAILABLE' | 'CORRUPT_SNAPSHOT' | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'STORAGE_WRITE_FAILED' | 'STORAGE_CHANGED' | 'INVALID_SNAPSHOT' | 'STALE_GENERATION' | 'DRAFT_CONFLICT';

export type PersistenceResult = { ok: true } | { ok: false; code: PersistenceErrorCode };

export type VerifyVisitRequest = Readonly<{
  visitId: string;
  revision: number;
  expectedGeneration: number;
  expectedFingerprint: string;
}>;

export type VerificationErrorCode = PersistenceErrorCode
  | 'INVALID_VERIFICATION_REQUEST' | 'VISIT_NOT_FOUND' | 'VISIT_NOT_SYNCED'
  | 'RECORD_MISMATCH' | 'INVALID_VERIFICATION_TIME';

export type VerifyVisitResult =
  | { ok: true; visit: Visit; duplicate: boolean }
  | { ok: false; code: VerificationErrorCode };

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
  /** Administrative review of exactly the opened, synchronized revision. */
  verifyVisit(request: VerifyVisitRequest): VerifyVisitResult;
}
