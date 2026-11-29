import type { Field, FindingContext, Source, Visit, VocabularySnapshot } from './types';

export type RequiredField = 'bp' | 'monthsPregnant' | 'followUpDate';
export type ClinicalField = RequiredField | 'symptoms' | 'medicinesGiven';

export type ClinicalValues = {
  bp: { systolic: number; diastolic: number };
  monthsPregnant: number;
  followUpDate: string;
  symptoms: string[];
  medicinesGiven: string[];
};

export type CandidateFields = { [K in ClinicalField]: Field<ClinicalValues[K]> };

/** UTF-16 offsets into the ORIGINAL transcript; end is exclusive. */
export type EvidenceSpan = {
  field: ClinicalField;
  start: number;
  end: number;
  text: string;
};

export type ParseAmbiguity = {
  field: ClinicalField;
  reason: string;
  evidence: string[];
};

export type DraftIdentity = Readonly<Pick<Visit,
  'id' | 'beneficiaryId' | 'visitType' | 'ancStage' | 'revision' | 'visitDate'
>>;

/**
 * Immutable context captured when a parse request STARTS (beginParseRequest).
 * A result is applied only if this still matches the engine's active draft,
 * beneficiary, session and active request. Never filled in when a result arrives.
 */
export type ParseOrigin = Readonly<{
  draftId: string;
  beneficiaryId: string;
  sessionId: string;
  /** Unique per request within a session; a newer request supersedes older ones. */
  requestId: string;
}>;

/** A targeted correction additionally binds to the requested field and its version at request time. */
export type TargetedParseOrigin<K extends ClinicalField = ClinicalField> = ParseOrigin & Readonly<{
  field: K;
  fieldVersion: number;
}>;

export type ActiveParseRequest =
  | Readonly<{ kind: 'full'; origin: ParseOrigin }>
  | Readonly<{ kind: 'targeted'; origin: TargetedParseOrigin }>;

export type ParseRejectionCode =
  | 'ORIGIN_MISSING' | 'INVALID_ENGINE_STATE' | 'DRAFT_MISMATCH' | 'BENEFICIARY_MISMATCH'
  | 'SESSION_MISMATCH' | 'NO_ACTIVE_REQUEST' | 'REQUEST_SUPERSEDED' | 'REQUEST_KIND_MISMATCH'
  | 'TARGET_FIELD_MISMATCH' | 'TARGET_VERSION_STALE';

export type ParseContext = {
  draft: DraftIdentity;
  source: Source;
  /** Required for any result that will be applied; the parser only echoes it. */
  origin?: ParseOrigin | TargetedParseOrigin;
  vocabulary?: VocabularySnapshot;
};

/** Clinical candidates only: parser output cannot assign identity or workflow state. */
export type ParseResult = {
  transcript: string;
  /** Matching representation only; evidence always references transcript. */
  normalizedTranscript?: string;
  source: Source;
  fields: CandidateFields;
  evidenceSpans: EvidenceSpan[];
  ambiguities: ParseAmbiguity[];
  notes: string;
  /** Echo of ParseContext.origin; undefined results are always rejected by apply. */
  origin?: ParseOrigin;
};

export type TargetedParseResult<K extends ClinicalField> = Omit<ParseResult, 'fields' | 'origin'> & {
  field: K;
  candidate: CandidateFields[K];
  origin?: TargetedParseOrigin<K>;
};

export type OptionalField = 'symptoms' | 'medicinesGiven';

/** An optional finding the Phase 3 controller must clarify or have acknowledged as unknown. */
export type OptionalClarification = Readonly<{
  field: OptionalField;
  concept: string;
  context: FindingContext;
  evidence: readonly string[];
}>;

/** Phase 3 resolves one ambiguous finding: choose a status, or acknowledge it as unknown. */
export type FindingResolution = 'present' | 'absent' | 'unresolved';

export const REQUIRED_FIELD_ORDER: readonly RequiredField[] = [
  'bp', 'monthsPregnant', 'followUpDate',
];

export const SYMPTOMS = ['swelling', 'fever', 'headache', 'bleeding', 'blurred_vision'] as const;
export type SymptomCode = typeof SYMPTOMS[number];
export const MEDICINE_CODES = ['IFA', 'TT'] as const;
export type MedicineCode = typeof MEDICINE_CODES[number];
