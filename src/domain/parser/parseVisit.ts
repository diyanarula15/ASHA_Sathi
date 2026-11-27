import type { CandidateFields, ClinicalField, ClinicalValues, ParseContext, ParseResult, TargetedParseResult } from '../engineContracts';
import { isISODate } from '../date';
import { normalizeTranscript } from '../language/normalize';
import { parseBP, parsePregnancy } from './clinical';
import { missing, residualNotes, type ParsedField } from './common';
import { parseFollowUp } from './followUp';
import { parseMedicines, parseSymptoms } from './optional';

type ParsedFields = { [K in ClinicalField]: ParsedField<ClinicalValues[K]> };

function parse(transcript: string, context: ParseContext, target?: ClinicalField): ParseResult {
  if (!isISODate(context.draft.visitDate)) throw new RangeError('Parser requires a valid ISO visit date.');
  const { tokens } = normalizeTranscript(transcript);
  const results: ParsedFields = {
    bp: !target || target === 'bp' ? parseBP(transcript, tokens, context, target === 'bp') : missing(),
    monthsPregnant: !target || target === 'monthsPregnant' ? parsePregnancy(transcript, tokens, context, target === 'monthsPregnant') : missing(),
    followUpDate: !target || target === 'followUpDate' ? parseFollowUp(transcript, tokens, context, target === 'followUpDate') : missing(),
    symptoms: !target || target === 'symptoms' ? parseSymptoms(transcript, tokens, context) : missing(),
    medicinesGiven: !target || target === 'medicinesGiven' ? parseMedicines(transcript, tokens, context) : missing(),
  };
  const consumed = new Set(Object.values(results).flatMap(({ consumed }) => [...consumed]));
  const fields: CandidateFields = {
    bp: results.bp.candidate,
    monthsPregnant: results.monthsPregnant.candidate,
    followUpDate: results.followUpDate.candidate,
    symptoms: results.symptoms.candidate,
    medicinesGiven: results.medicinesGiven.candidate,
  };
  return {
    transcript,
    source: context.source,
    fields,
    evidenceSpans: Object.values(results).flatMap(({ spans }) => spans).sort((a, b) => a.start - b.start || a.end - b.end),
    ambiguities: (Object.keys(results) as ClinicalField[]).flatMap((field) => {
      const result = results[field];
      return result.candidate.state === 'ambiguous'
        ? [{ field, reason: result.reason ?? 'REQUIRES_CLARIFICATION', evidence: [...result.candidate.evidence] }]
        : [];
    }),
    notes: residualNotes(transcript, tokens, consumed),
  };
}

/** Accept finalized browser text or explicit sample/typed submissions, never audio. */
export function parseVisit(transcript: string, context: ParseContext): ParseResult {
  return parse(transcript, context);
}

/** Only the requested clinical field is returned; unrelated text remains in notes. */
export function parseTargetedField<K extends ClinicalField>(field: K, transcript: string, context: ParseContext): TargetedParseResult<K> {
  const result = parse(transcript, context, field);
  return {
    field,
    candidate: result.fields[field],
    transcript: result.transcript,
    source: result.source,
    evidenceSpans: result.evidenceSpans,
    ambiguities: result.ambiguities,
    notes: result.notes,
  };
}
