import type { Field, Source, Visit } from './types';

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

export type ParseContext = {
  draft: DraftIdentity;
  source: Source;
};

/** Clinical candidates only: parser output cannot assign identity or workflow state. */
export type ParseResult = {
  transcript: string;
  source: Source;
  fields: CandidateFields;
  evidenceSpans: EvidenceSpan[];
  ambiguities: ParseAmbiguity[];
  notes: string;
};

export type TargetedParseResult<K extends ClinicalField> = Omit<ParseResult, 'fields'> & {
  field: K;
  candidate: CandidateFields[K];
};

export const REQUIRED_FIELD_ORDER: readonly RequiredField[] = [
  'bp', 'monthsPregnant', 'followUpDate',
];

export const SYMPTOMS = ['swelling', 'fever', 'headache', 'bleeding', 'blurred_vision'] as const;
export type SymptomCode = typeof SYMPTOMS[number];
export type MedicineCode = 'IFA' | 'TT';
