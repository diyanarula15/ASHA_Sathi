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
  readonly revision: 1;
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
