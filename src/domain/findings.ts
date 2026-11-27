import type { FieldState, FindingContext, FindingStatus, ReportedFinding } from './types';

/**
 * Shared optional-finding rules (lead-owned contract). The parser builds candidates with
 * these helpers and the confirmation engine recomputes with them after a resolution, so both
 * sides always agree on how findings map to a field's value and state.
 */

/** Statuses that state a current fact. Only 'present' may ever drive a review flag. */
export const ESTABLISHED_STATUSES: readonly FindingStatus[] = ['present', 'absent'];

/**
 * Merge per-mention findings into one finding per concept, in first-mention order.
 * - same concept, same established status      → one finding, evidence merged (deduplicated)
 * - same concept, present AND absent           → ambiguous / contradictory
 * - any ambiguous mention of a concept         → ambiguous (keeps the first ambiguous context)
 * - established + not_reported for one concept → the established status wins
 *   ("bleeding nahi hai, bleeding hone par batana" = absent)
 * - only not_reported mentions                 → not_reported
 */
export function mergeFindings(mentions: readonly ReportedFinding[]): ReportedFinding[] {
  const order: string[] = [];
  const grouped = new Map<string, ReportedFinding[]>();
  for (const mention of mentions) {
    if (!grouped.has(mention.concept)) {
      grouped.set(mention.concept, []);
      order.push(mention.concept);
    }
    grouped.get(mention.concept)!.push(mention);
  }
  return order.map((concept) => {
    const group = grouped.get(concept)!;
    const evidence = [...new Set(group.flatMap(({ evidence: items }) => items))];
    const has = (status: FindingStatus) => group.some((item) => item.status === status);
    const first = (status: FindingStatus) => group.find((item) => item.status === status)!;
    let status: FindingStatus;
    let context: FindingContext;
    if (has('present') && has('absent')) {
      status = 'ambiguous';
      context = 'contradictory';
    } else if (has('ambiguous')) {
      status = 'ambiguous';
      context = first('ambiguous').context;
    } else if (has('unresolved')) {
      status = 'unresolved';
      context = first('unresolved').context;
    } else if (has('present')) {
      status = 'present';
      context = first('present').context;
    } else if (has('absent')) {
      status = 'absent';
      context = first('absent').context;
    } else {
      status = 'not_reported';
      context = group[0]!.context;
    }
    return { concept, status, context, evidence };
  });
}

/**
 * Field value and state implied by merged findings.
 * - no findings, or only not_reported / unresolved ones → value null, state 'missing'
 *   (nothing current was established; unknown stays unknown)
 * - any ambiguous finding → state 'ambiguous'; value lists present concepts if any
 *   established finding exists, else null
 * - otherwise → state 'needs_confirmation'; value = present concepts ([] = only absences)
 */
export function summarizeFindings(findings: readonly ReportedFinding[]): { value: string[] | null; state: FieldState } {
  const established = findings.some(({ status }) => ESTABLISHED_STATUSES.includes(status));
  const present = findings.filter(({ status }) => status === 'present').map(({ concept }) => concept);
  const value = established ? present : null;
  if (findings.some(({ status }) => status === 'ambiguous')) return { value, state: 'ambiguous' };
  if (!established) return { value: null, state: 'missing' };
  return { value, state: 'needs_confirmation' };
}

/** Concepts explicitly reported present. Review rules must use this, never raw mentions. */
export function presentConcepts(findings: readonly ReportedFinding[] | undefined, legacyValue: readonly string[] | null): string[] {
  if (findings === undefined) return legacyValue ? [...legacyValue] : [];
  return findings.filter(({ status }) => status === 'present').map(({ concept }) => concept);
}
