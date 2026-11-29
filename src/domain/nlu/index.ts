import bundledModel from './intentModel.json';
import { scoreIntentModel } from './intentClassifier';
import type { IntentModelArtifact, NluIntentPrediction } from './types';

export { repairHindiAsrForAssistant } from './asrRepair';
export { extractEntityQueryForIntent, extractIntentFeatures } from './features';
export { scoreIntentModel, validateIntentModelArtifact } from './intentClassifier';
export {
  decodeMiniTransformer,
  normalizeForTransformer,
  runMiniTransformer,
  tokenizeForMiniTransformer,
  type DecodedMiniTransformer,
  type MiniTransformerOutput,
} from './miniTransformer';
export { foldHinglishPhonetic, toPhoneticTokens, transliterateDevanagariWord } from './transliterate';
export { buildUnigramTokenizer, tokenizeUnigram, type UnigramTokenizer } from './unigram';
export {
  getLoadedAssistantNluModel,
  preloadAssistantNluModel,
  setLoadedAssistantNluModel,
} from './modelLoader';
export {
  SAFE_FALLBACK_LABELS,
  type BranchFusionConfig,
  type IntentModelArtifact,
  type IntentModelThresholds,
  type MiniTransformerModel,
  type NluIntentLabel,
  type NluIntentPrediction,
  type SafeFallbackIntentLabel,
  type SemanticSubspaceModel,
} from './types';

export function getBundledIntentModel(): IntentModelArtifact {
  return bundledModel as unknown as IntentModelArtifact;
}

export function classifyAssistantFallback(
  normalizedText: string,
  tokens: readonly string[],
): NluIntentPrediction {
  return scoreIntentModel(normalizedText, tokens, bundledModel);
}
