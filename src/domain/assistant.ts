import {
  parseAssistantCommandAsync,
  parseAssistantCommandWithTraceCore,
  resolveBeneficiaryQuery,
  type AssistantIntent,
  type AssistantParseOptions,
  type AssistantParseResult,
  type AssistantParseTrace,
  type PatientMatchResult,
} from './assistantCore';
import { getBundledIntentModel, setLoadedAssistantNluModel } from './nlu';

export {
  parseAssistantCommandAsync,
  resolveBeneficiaryQuery,
  type AssistantIntent,
  type AssistantParseOptions,
  type AssistantParseResult,
  type AssistantParseTrace,
  type PatientMatchResult,
};

// Synchronously register the bundled offline model for direct domain callers and test suites.
// The production app imports `assistantCore` + lazy `preloadAssistantNluModel()` instead so the
// 1.3 MB gzip model stays in a separate async chunk out of the initial page bundle.
setLoadedAssistantNluModel(getBundledIntentModel());

/** Deterministic intent classification with calibrated offline ASHA-NLU v3 fallback. */
export function parseAssistantCommandWithTrace(
  transcript: string,
  options?: AssistantParseOptions,
): AssistantParseTrace {
  if (options && 'artifact' in options) {
    return parseAssistantCommandWithTraceCore(transcript, options);
  }
  return parseAssistantCommandWithTraceCore(transcript, {
    ...options,
    artifact: getBundledIntentModel(),
  });
}

/** Deterministic intent classification for explicit Voice Assistant commands, with safe NLU fallback. */
export function parseAssistantCommand(
  transcript: string,
  options?: AssistantParseOptions,
): AssistantParseResult {
  return parseAssistantCommandWithTrace(transcript, options).result;
}
