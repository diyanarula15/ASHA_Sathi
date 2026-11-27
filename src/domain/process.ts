import type { Source } from './types';
import type { ClinicalField } from './engineContracts';
import {
  applyParseResult, applyTargetedParseResult, freezeClone, validateForFinalization,
  type EngineState,
} from './confirmation';
import { parseTargetedField, parseVisit } from './parser/parseVisit';
import { evaluateFinalReview, evaluateProvisionalReview, type ReviewRuleConfig } from './rules';

/** Caller supplies only finalized or explicitly submitted text. No browser event handling here. */
export function processTranscript(state: EngineState, transcript: string, source: Source) {
  const parsed = parseVisit(transcript, { draft: state.visit, source });
  const next = applyParseResult(state, parsed);
  return { state: next, parsed, review: evaluateProvisionalReview(next.visit) };
}

export function processTargetedAnswer<K extends ClinicalField>(
  state: EngineState, field: K, transcript: string, source: Source,
) {
  const parsed = parseTargetedField(field, transcript, { draft: state.visit, source });
  const next = applyTargetedParseResult(state, parsed);
  return { state: next, parsed, review: evaluateProvisionalReview(next.visit) };
}

/** A validated, frozen candidate only. Persistence/status transitions belong to later phases. */
export function prepareRecordFinalization(
  state: EngineState, config?: ReviewRuleConfig,
): ReturnType<typeof validateForFinalization> {
  const result = validateForFinalization(state);
  if (!result.ok) return result;
  const review = evaluateFinalReview(result.candidate, config);
  return {
    ok: true,
    candidate: freezeClone({
      ...result.candidate,
      visit: { ...result.candidate.visit, flags: review.flags, ruleVersion: review.ruleVersion },
    }),
  };
}
