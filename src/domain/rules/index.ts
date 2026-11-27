import {
  freezeClone, getSaveEligibility, type EngineState, type FinalizationCandidate,
} from '../confirmation';
import { presentConcepts } from '../findings';
import type { Field, ReviewFlag, Visit } from '../types';
import { validateBP, validateOptionalFindings, validateOptionalList } from '../validation';

export type ReviewRuleConfig = Readonly<{
  version: string;
  systolicThreshold: number;
  diastolicThreshold: number;
}>;

export const DEMO_ANC_RULES: ReviewRuleConfig = Object.freeze({
  version: 'demo-anc-v1', systolicThreshold: 140, diastolicThreshold: 90,
});

export type ReviewEvaluation = {
  mode: 'provisional' | 'final';
  ruleVersion: string;
  flags: ReviewFlag[];
};

function checkedConfig(config: ReviewRuleConfig): ReviewRuleConfig {
  if (typeof config.version !== 'string' || !config.version.trim()
    || !Number.isInteger(config.systolicThreshold) || config.systolicThreshold < 1
    || !Number.isInteger(config.diastolicThreshold) || config.diastolicThreshold < 1) {
    throw new RangeError('Review configuration requires a version and positive integer thresholds.');
  }
  return config;
}

function metadataUsable<T>(field: Field<T>): boolean {
  return Number.isSafeInteger(field.version) && field.version >= 1
    && ['browser', 'sample', 'typed', 'keypad'].includes(field.source ?? '')
    && Array.isArray(field.evidence) && field.evidence.length > 0
    && Array.from(field.evidence).every((value) => typeof value === 'string' && value.trim().length > 0);
}

function usableCandidate<T>(field: Field<T>): field is Field<T> & { value: T } {
  return (field.state === 'needs_confirmation' || field.state === 'confirmed')
    && field.value !== null && metadataUsable(field);
}

/** Concepts that may drive flags, plus the evidence supporting them. */
type OptionalFacts = { concepts: string[]; evidenceFor: (concepts: string[]) => string[] };

/**
 * Legacy symptoms (no findings): unchanged, only needs_confirmation/confirmed contribute.
 * With findings: needs_confirmation, confirmed or ambiguous fields contribute, but only
 * concepts whose finding is 'present' (never ambiguous, absent, not_reported or unresolved).
 */
function symptomFacts(visit: Visit): OptionalFacts | null {
  const field = visit.symptoms;
  if (field.findings === undefined) {
    if (!usableCandidate(field) || !validateOptionalList('symptoms', field.value).valid) return null;
    return { concepts: presentConcepts(undefined, field.value), evidenceFor: () => [...field.evidence] };
  }
  const contributes = field.state === 'needs_confirmation' || field.state === 'confirmed' || field.state === 'ambiguous';
  if (!contributes || !metadataUsable(field) || !validateOptionalFindings('symptoms', field.value, field.findings).valid) return null;
  const present = field.findings.filter(({ status }) => status === 'present');
  return {
    concepts: presentConcepts(field.findings, field.value),
    evidenceFor: (concepts) => present
      .filter(({ concept }) => concepts.includes(concept))
      .flatMap(({ evidence }) => evidence),
  };
}

function uniqueEvidence(...groups: string[][]): string[] {
  return [...new Set(groups.flat())];
}

function evaluate(visit: Visit, mode: ReviewEvaluation['mode'], config: ReviewRuleConfig): ReviewEvaluation {
  checkedConfig(config);
  const bp = usableCandidate(visit.bp) && validateBP(visit.bp.value).valid ? visit.bp : null;
  const symptoms = symptomFacts(visit);
  const thresholdReached = bp !== null && (bp.value.systolic >= config.systolicThreshold
    || bp.value.diastolic >= config.diastolicThreshold);
  const flags: ReviewFlag[] = [];
  if (thresholdReached && bp) {
    flags.push({ code: 'BP_REVIEW', reason: 'BP सीमा तक पहुँचा', evidence: [...bp.evidence] });
  }
  if (symptoms?.concepts.includes('bleeding')) {
    flags.push({ code: 'BLEEDING_REVIEW', reason: 'खून आना बताया गया', evidence: symptoms.evidenceFor(['bleeding']) });
  }
  const symptomMatches = ['headache', 'blurred_vision'].filter((concept) => symptoms?.concepts.includes(concept));
  if (thresholdReached && bp && symptoms && symptomMatches.length > 0) {
    flags.push({
      code: 'BP_WITH_SYMPTOMS',
      reason: 'बढ़े हुए BP के साथ सिरदर्द या धुंधला दिखना बताया गया',
      evidence: uniqueEvidence(bp.evidence, symptoms.evidenceFor(symptomMatches)),
    });
  }
  return freezeClone({ mode, ruleVersion: config.version, flags });
}

/** Candidate flags are a preview, never proof of confirmed facts or clinical safety. */
export function evaluateProvisionalReview(
  visit: Visit, config: ReviewRuleConfig = DEMO_ANC_RULES,
): ReviewEvaluation {
  return evaluate(visit, 'provisional', config);
}

/** Recheck the domain gate: a typed candidate alone cannot bypass current receipts/acknowledgment. */
export function evaluateFinalReview(
  candidate: FinalizationCandidate, config: ReviewRuleConfig = DEMO_ANC_RULES,
): ReviewEvaluation {
  const state: EngineState = {
    ...candidate, activePrompt: null, promptSequence: 0, requestSequence: 0, activeParseRequest: null,
  };
  const eligibility = getSaveEligibility(state);
  if (!eligibility.eligible) {
    throw new TypeError(`Final review requires a validated current record: ${eligibility.reasons.map(({ code }) => code).join(', ')}`);
  }
  return evaluate(candidate.visit, 'final', config);
}
