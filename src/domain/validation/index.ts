import { isISODate } from '../date';
import { SYMPTOMS, type ClinicalField } from '../engineContracts';
import { summarizeFindings } from '../findings';
import type { FindingContext, FindingStatus, ReportedFinding } from '../types';

export type ValidationResult = { valid: boolean; errors: string[] };

const FINDING_STATUSES: readonly FindingStatus[] = ['present', 'absent', 'ambiguous', 'not_reported', 'unresolved'];
const FINDING_CONTEXTS: readonly FindingContext[] = [
  'reported', 'negated', 'conditional', 'hypothetical', 'discussion', 'instruction',
  'planned', 'historical', 'question', 'uncertain', 'contradictory', 'alternative',
  'unspecified', 'clarified', 'acknowledged_unknown',
];

function result(errors: string[]): ValidationResult {
  return { valid: errors.length === 0, errors };
}

/** These are prototype input-quality bounds, not clinical normality thresholds. */
export function validateBP(value: unknown): ValidationResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return result(['BP_PAIR_REQUIRED']);
  }
  const { systolic, diastolic } = value as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof systolic !== 'number' || !Number.isInteger(systolic) || systolic < 70 || systolic > 250) {
    errors.push('SYSTOLIC_INTEGER_70_250');
  }
  if (typeof diastolic !== 'number' || !Number.isInteger(diastolic) || diastolic < 40 || diastolic > 150) {
    errors.push('DIASTOLIC_INTEGER_40_150');
  }
  if (typeof systolic === 'number' && typeof diastolic === 'number' && systolic <= diastolic) {
    errors.push('SYSTOLIC_MUST_EXCEED_DIASTOLIC');
  }
  return result(errors);
}

export function validateMonths(value: unknown): ValidationResult {
  return result(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10
    ? [] : ['MONTHS_INTEGER_1_10']);
}

export function validateFollowUpDate(value: unknown, visitDate: string): ValidationResult {
  const errors: string[] = [];
  if (!isISODate(visitDate)) errors.push('INVALID_VISIT_DATE');
  if (!isISODate(value)) errors.push('INVALID_FOLLOW_UP_DATE');
  else if (isISODate(visitDate) && value < visitDate) errors.push('FOLLOW_UP_BEFORE_VISIT');
  return result(errors);
}

/** null is unknown, and is validated separately from an explicitly reported []. */
export function validateOptionalList(field: 'symptoms' | 'medicinesGiven', value: unknown): ValidationResult {
  if (!Array.isArray(value) || Array.from(value).some((item) => typeof item !== 'string')) {
    return result(['OPTIONAL_LIST_REQUIRED']);
  }
  const allowed: readonly string[] = field === 'symptoms' ? SYMPTOMS : ['IFA', 'TT'];
  const errors: string[] = [];
  if (value.some((item: string) => !allowed.includes(item))) errors.push('UNSUPPORTED_OPTIONAL_VALUE');
  if (new Set(value).size !== value.length) errors.push('DUPLICATE_OPTIONAL_VALUE');
  return result(errors);
}

/**
 * Per-concept findings for an optional field. `value` must equal the present concepts that
 * summarizeFindings derives from the findings (same order), so value and findings cannot diverge.
 */
export function validateOptionalFindings(field: 'symptoms' | 'medicinesGiven', value: unknown, findings: unknown): ValidationResult {
  if (!Array.isArray(findings)) return result(['FINDINGS_ARRAY_REQUIRED']);
  const allowed: readonly string[] = field === 'symptoms' ? SYMPTOMS : ['IFA', 'TT'];
  const sentinel = field === 'symptoms' ? 'all_symptoms_absent' : 'all_medicines_absent';
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.from(findings as unknown[])) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push('FINDING_OBJECT_REQUIRED');
      continue;
    }
    const { concept, status, context, evidence } = item as Record<string, unknown>;
    const isSentinel = concept === sentinel;
    if (typeof concept !== 'string' || (!allowed.includes(concept) && !isSentinel)) errors.push('UNSUPPORTED_OPTIONAL_VALUE');
    else if (seen.has(concept)) errors.push('DUPLICATE_OPTIONAL_VALUE');
    else seen.add(concept);
    if (typeof status !== 'string' || !FINDING_STATUSES.includes(status as FindingStatus)) errors.push('FINDING_STATUS_INVALID');
    // A general-absence claim can be denied (absent), contested (ambiguous) or acknowledged as
    // unknown (unresolved); it can never be an affirmative concept.
    else if (isSentinel && status !== 'absent' && status !== 'ambiguous' && status !== 'unresolved') errors.push('FINDING_STATUS_INVALID');
    if (typeof context !== 'string' || !FINDING_CONTEXTS.includes(context as FindingContext)) errors.push('FINDING_CONTEXT_INVALID');
    if (!Array.isArray(evidence) || evidence.length === 0
      || Array.from(evidence as unknown[]).some((text) => typeof text !== 'string' || text.trim().length === 0)) {
      errors.push('FINDING_EVIDENCE_REQUIRED');
    }
  }
  if (errors.length === 0) {
    const hasSentinelAbsent = (findings as ReportedFinding[]).some(({ concept, status }) => concept === sentinel && status === 'absent');
    const hasConceptPresent = (findings as ReportedFinding[]).some(({ concept, status }) => concept !== sentinel && status === 'present');
    if (hasSentinelAbsent && hasConceptPresent) errors.push('FINDINGS_CONTRADICTORY');
    const expected = summarizeFindings(findings as ReportedFinding[]).value;
    if (JSON.stringify(value) !== JSON.stringify(expected)) errors.push('FINDINGS_VALUE_MISMATCH');
  }
  return result(errors);
}

export function validateClinicalField(field: ClinicalField, value: unknown, visitDate: string): ValidationResult {
  switch (field) {
    case 'bp': return validateBP(value);
    case 'monthsPregnant': return validateMonths(value);
    case 'followUpDate': return validateFollowUpDate(value, visitDate);
    case 'symptoms':
    case 'medicinesGiven': return validateOptionalList(field, value);
  }
}
