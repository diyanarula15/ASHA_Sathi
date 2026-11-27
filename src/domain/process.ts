import type { Source } from './types';
import type { ClinicalField } from './engineContracts';
import {
  beginParseRequest, beginTargetedParseRequest, freezeClone, tryApplyParseResult,
  tryApplyTargetedParseResult, validateForFinalization, type EngineState,
} from './confirmation';
import { parseTargetedField, parseVisit } from './parser/parseVisit';
import { evaluateFinalReview, evaluateProvisionalReview, type ReviewRuleConfig } from './rules';

/**
 * Caller supplies only finalized or explicitly submitted text. No browser event handling here.
 * A rejected result leaves the caller's state untouched (the request is never committed).
 */
export function processTranscript(state: EngineState, transcript: string, source: Source) {
  const begun = beginParseRequest(state);
  const parsed = parseVisit(transcript, { draft: begun.state.visit, source, origin: begun.origin });
  const applied = tryApplyParseResult(begun.state, parsed);
  const next = applied.outcome === 'applied' ? applied.state : state;
  return {
    state: next, parsed, review: evaluateProvisionalReview(next.visit),
    outcome: applied.outcome, reason: applied.reason,
  };
}

export function processTargetedAnswer<K extends ClinicalField>(
  state: EngineState, field: K, transcript: string, source: Source,
) {
  const begun = beginTargetedParseRequest(state, field);
  const parsed = parseTargetedField(field, transcript, { draft: begun.state.visit, source, origin: begun.origin });
  const applied = tryApplyTargetedParseResult(begun.state, parsed);
  const next = applied.outcome === 'applied' ? applied.state : state;
  return {
    state: next, parsed, review: evaluateProvisionalReview(next.visit),
    outcome: applied.outcome, reason: applied.reason,
  };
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
