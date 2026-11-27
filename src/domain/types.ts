/** Shared contracts from the v1.2 technical requirements, sections 4–5. */
export type FieldState =
  | 'missing'
  | 'invalid'
  | 'ambiguous'
  | 'needs_confirmation'
  | 'confirmed';

export type Source = 'browser' | 'sample' | 'typed' | 'keypad';

/** Confirmation applies only when confirmedVersion matches this exact version. */
export type Field<T> = {
  value: T | null;
  state: FieldState;
  source: Source | null;
  evidence: string[];
  version: number;
  confirmedVersion: number | null;
  confirmedAt: string | null;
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
