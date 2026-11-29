/** Shared contracts from the v1.2 technical requirements, sections 4–5. */
export type FieldState =
  | 'missing'
  | 'invalid'
  | 'ambiguous'
  | 'needs_confirmation'
  | 'confirmed';

export type Source = 'browser' | 'sample' | 'typed' | 'keypad';

/**
 * One independently reported optional fact (symptom or medicine).
 * For symptoms: present = reported now, absent = explicitly denied.
 * For medicines: present = explicitly administered, absent = explicitly not administered.
 * ambiguous = needs clarification (question, uncertain, contradictory, historical, "IFA ya TT").
 * not_reported = mentioned without establishing a current fact (conditional, hypothetical,
 *   discussion, instruction, planned). Never a finding, never flags, never blocks save.
 * unresolved = an ambiguous finding the ASHA explicitly acknowledged as unknown. Never affirmative.
 */
export type FindingStatus = 'present' | 'absent' | 'ambiguous' | 'not_reported' | 'unresolved';

export type FindingContext =
  | 'reported' | 'negated' | 'conditional' | 'hypothetical' | 'discussion' | 'instruction'
  | 'planned' | 'historical' | 'question' | 'uncertain' | 'contradictory' | 'alternative'
  | 'unspecified' | 'clarified' | 'acknowledged_unknown';

export type ReportedFinding = {
  concept: string;
  status: FindingStatus;
  context: FindingContext;
  /** Original transcript text for this finding; never empty. */
  evidence: string[];
};

/** Confirmation applies only when confirmedVersion matches this exact version. */
export type Field<T> = {
  value: T | null;
  state: FieldState;
  source: Source | null;
  evidence: string[];
  version: number;
  confirmedVersion: number | null;
  confirmedAt: string | null;
  /**
   * Optional fields (symptoms, medicinesGiven) only. When present, `value` must equal
   * the concepts with status 'present', in first-mention order (see domain/findings.ts).
   * Absent on required fields and on legacy optional candidates.
   */
  findings?: ReportedFinding[];
};

/** Assigned by the selected due-list record; never inferred from speech. */
export type AncStage = 1 | 2 | 3 | 4;

export type Beneficiary = {
  readonly id: string;
  name: string;
  husbandName: string;
  householdLabel: string;
  readonly visitType: 'ANC';
  readonly ancStage: AncStage;
  /** ISO calendar date in Asia/Kolkata (YYYY-MM-DD). */
  dueDate: string;
};

export type ReviewFlag = {
  code: string;
  reason: string;
  evidence: string[];
};

export type Visit = {
  readonly id: string;
  readonly revision: number;
  readonly beneficiaryId: string;
  readonly visitType: 'ANC';
  readonly ancStage: AncStage;
  /** ISO calendar date in Asia/Kolkata (YYYY-MM-DD). */
  visitDate: string;
  /** UTC ISO instant; all timestamp fields use the same convention. */
  createdAt: string;
  savedAt: string | null;
  monthsPregnant: Field<number>;
  bp: Field<{ systolic: number; diastolic: number }>;
  followUpDate: Field<string>;
  /** null = unknown; [] with evidence = explicitly reported absence. */
  symptoms: Field<string[]>;
  medicinesGiven: Field<string[]>;
  notes: string;
  transcript: string;
  flags: ReviewFlag[];
  /** Empty until review rules have actually been evaluated in a later phase. */
  ruleVersion: string;
  status: 'working' | 'saved';
  syncStatus: 'not_queued' | 'queued' | 'syncing' | 'synced' | 'failed';
  verificationStatus: 'not_submitted' | 'pending' | 'verified';
  syncedAt: string | null;
  verifiedAt: string | null;
  verifiedRevision: number | null;
};

export type CorrectionField = 'bp' | 'monthsPregnant' | 'followUpDate' | 'symptoms' | 'medicinesGiven' | 'notes';

export type FieldResolutionKind = 'edited' | 'confirmed_unchanged' | 'kept_unknown';

export type FieldResolution = Readonly<{
  field: CorrectionField;
  kind: FieldResolutionKind;
  explanation: string;
  resolvedAt: string;
}>;

export type CorrectionRequestStatus = 'requested' | 'resubmitted_locally' | 'resolved_after_sync';

export type CorrectionRequest = Readonly<{
  id: string;
  visitId: string;
  targetRevision: number;
  targetFingerprint: string;
  fields: readonly CorrectionField[];
  reason: string;
  createdAt: string;
  deliveredToLocal: boolean;
  deliveredAt: string | null;
  status: CorrectionRequestStatus;
  replacementRevision: number | null;
}>;

export type RevisionLink = Readonly<{
  visitId: string;
  revision: number;
  previousRevision: number;
  correctionRequestId: string;
  revisedAt: string;
  resolutions: readonly FieldResolution[];
}>;

export type FollowUpCompletion = Readonly<{
  taskId: string;
  sourceVisitId: string;
  sourceRevisionAtCompletion: number;
  dueDateAtCompletion: string;
  completedByVisitId: string;
  completedAt: string;
}>;

export type FollowUpDraftLink = Readonly<{
  taskId: string;
  sourceVisitId: string;
  sourceRevision: number;
  dueDate: string;
}>;

export type CorrectionDraftMeta = Readonly<{
  requestId: string;
  targetRevision: number;
  resolutions: Partial<Record<CorrectionField, FieldResolution>>;
}>;

export type VocabularyTarget =
  | { kind: 'symptom'; code: 'swelling' | 'fever' | 'headache' | 'bleeding' | 'blurred_vision' }
  | { kind: 'medicine'; code: 'IFA' | 'TT' }
  | { kind: 'beneficiary'; beneficiaryId: string }
  | { kind: 'hint'; term: string };

export type VocabularyEntry = Readonly<{
  id: string;
  alias: string;
  normalizedAlias: string;
  target: VocabularyTarget;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}>;

export type VocabularySnapshot = Readonly<{
  version: number;
  scopeId: string;
  entries: readonly VocabularyEntry[];
}>;

export type PersistedVocabularyState = Readonly<{
  version: number;
  scopes: Readonly<Record<string, readonly VocabularyEntry[]>>;
}>;

export type OutboxItem = {
  visitId: string;
  revision: number;
  attempts: number;
  lastError: string | null;
};

export interface SpeechProvider {
  start(
    options: { sessionId: string; language: string },
    emit: (event: SpeechEvent) => void,
  ): Promise<void>;
  /** Finish recognition, allowing final events within a bounded timeout. */
  stop(): Promise<void>;
  /** Dispose the session and ignore its late results. */
  cancel(): void;
}

export type SpeechEvent = { sessionId: string } & (
  | { type: 'partial' | 'final'; text: string }
  | { type: 'error'; code: string; recoverable: boolean }
);
