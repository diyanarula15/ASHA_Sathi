import { isISODate } from '../date';
import { SYMPTOMS, type ClinicalField } from '../engineContracts';

export type ValidationResult = { valid: boolean; errors: string[] };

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

export function validateClinicalField(field: ClinicalField, value: unknown, visitDate: string): ValidationResult {
  switch (field) {
    case 'bp': return validateBP(value);
    case 'monthsPregnant': return validateMonths(value);
    case 'followUpDate': return validateFollowUpDate(value, visitDate);
    case 'symptoms':
    case 'medicinesGiven': return validateOptionalList(field, value);
  }
}
