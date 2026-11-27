import {
  freezeClone, getSaveEligibility, type EngineState, type FinalizationCandidate,
} from '../confirmation';
import type { Field, ReviewFlag, Visit } from '../types';
import { validateBP, validateOptionalList } from '../validation';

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

function usableCandidate<T>(field: Field<T>): field is Field<T> & { value: T } {
  return (field.state === 'needs_confirmation' || field.state === 'confirmed')
    && field.value !== null && Number.isSafeInteger(field.version) && field.version >= 1
    && ['browser', 'sample', 'typed', 'keypad'].includes(field.source ?? '')
    && Array.isArray(field.evidence) && field.evidence.length > 0
    && Array.from(field.evidence).every((value) => typeof value === 'string' && value.trim().length > 0);
}

function uniqueEvidence(...groups: string[][]): string[] {
  return [...new Set(groups.flat())];
}

function evaluate(visit: Visit, mode: ReviewEvaluation['mode'], config: ReviewRuleConfig): ReviewEvaluation {
  checkedConfig(config);
  const bp = usableCandidate(visit.bp) && validateBP(visit.bp.value).valid ? visit.bp : null;
  const symptoms = usableCandidate(visit.symptoms)
    && validateOptionalList('symptoms', visit.symptoms.value).valid ? visit.symptoms : null;
  const thresholdReached = bp !== null && (bp.value.systolic >= config.systolicThreshold
    || bp.value.diastolic >= config.diastolicThreshold);
  const flags: ReviewFlag[] = [];
  if (thresholdReached && bp) {
    flags.push({ code: 'BP_REVIEW', reason: 'BP सीमा तक पहुँचा', evidence: [...bp.evidence] });
  }
  if (symptoms?.value.includes('bleeding')) {
    flags.push({ code: 'BLEEDING_REVIEW', reason: 'खून आना बताया गया', evidence: [...symptoms.evidence] });
  }
  if (thresholdReached && bp && symptoms
    && (symptoms.value.includes('headache') || symptoms.value.includes('blurred_vision'))) {
    flags.push({
      code: 'BP_WITH_SYMPTOMS',
      reason: 'बढ़े हुए BP के साथ सिरदर्द या धुंधला दिखना बताया गया',
      evidence: uniqueEvidence(bp.evidence, symptoms.evidence),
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
  const state: EngineState = { ...candidate, activePrompt: null, promptSequence: 0 };
  const eligibility = getSaveEligibility(state);
  if (!eligibility.eligible) {
    throw new TypeError(`Final review requires a validated current record: ${eligibility.reasons.map(({ code }) => code).join(', ')}`);
  }
  return evaluate(candidate.visit, 'final', config);
}
