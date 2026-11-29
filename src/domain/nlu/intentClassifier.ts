import type { AssistantIntent } from '../assistant';
import { repairHindiAsrForAssistant } from './asrRepair';
import { extractEntityQueryForIntent, extractIntentFeatures } from './features';
import {
  decodeMiniTransformer,
  runMiniTransformer,
  validateMiniTransformerConfig,
  type DecodedMiniTransformer,
} from './miniTransformer';
import {
  SAFE_FALLBACK_LABELS,
  type IntentModelArtifact,
  type NluIntentLabel,
  type NluIntentPrediction,
  type SafeFallbackIntentLabel,
  type SemanticSubspaceModel,
} from './types';
import {
  buildUnigramTokenizer,
  bytesToInt16Array,
  bytesToUint16Array,
  decodeBase64ToBytes,
  tokenizeUnigram,
  type UnigramTokenizer,
} from './unigram';

const ALLOWED_LABELS = new Set<string>([...SAFE_FALLBACK_LABELS, 'out_of_scope']);
const SAFE_LABELS = new Set<string>(SAFE_FALLBACK_LABELS);
const CLINICAL_BP_READING_RE = /(?:\b\d{2,3}\s*\/\s*\d{2,3}\b|\b(?:bp|बीपी)\s+\d{2,3}\b)/i;
const CLINICAL_FOLLOW_UP_DICTATION_RE = /^(?:follow[\s-]+up|recheck|next\s+checkup)\s+(?:after|in)\s+(?:\d+|one|two|three|four|five|six|seven|ten|a)\s+(?:day|days|week|weeks|month|months)\b/i;
const SAVE_OR_SUBMIT_PARAPHRASE_RE = /(?:फाइनल\s*सेव|पक्का\s*करके\s*जमा|पक्का\s*सेव|submit\s+(?:this\s+)?(?:visit|record)|save\s+(?:this\s+)?visit)/i;

type IndexEntry = { vocabIndex: number; idf: number };

type DecodedSemantic = {
  dim: number;
  tokenizer: UnigramTokenizer;
  embeddings: Int8Array;
  scales: Float32Array;
  resNorms: Float32Array;
  resCorr: number;
  linearWeights: Float32Array;
  linearBiases: Float32Array;
  prototypes: Float32Array;
};

type CachedArtifact = {
  valid: boolean;
  vocabMap?: Map<string, IndexEntry>;
  classWeightsByFeature?: Map<number, number[]>;
  semantic?: DecodedSemantic | null;
  transformer?: DecodedMiniTransformer | null;
};

const artifactCache = new WeakMap<object, CachedArtifact>();

function validateSemanticUncached(sem: unknown, numClasses: number): sem is SemanticSubspaceModel {
  if (!sem || typeof sem !== 'object') return false;
  const s = sem as Record<string, unknown>;
  if (typeof s.teacherModelId !== 'string' || !s.teacherModelId) return false;
  if (typeof s.teacherRevision !== 'string' || !s.teacherRevision) return false;
  if (typeof s.teacherLicense !== 'string' || !s.teacherLicense) return false;
  if (typeof s.dim !== 'number' || !Number.isInteger(s.dim) || s.dim <= 0 || s.dim > 512) return false;
  if (typeof s.maxPieceLen !== 'number' || !Number.isInteger(s.maxPieceLen) || s.maxPieceLen <= 0) return false;
  if (!Array.isArray(s.pieces) || s.pieces.length === 0) return false;
  if (!s.pieces.every((p) => typeof p === 'string' && p.length > 0)) return false;
  if (
    typeof s.pieceScoresB64 !== 'string'
    || typeof s.embeddingsInt8B64 !== 'string'
    || typeof s.embeddingScalesB64 !== 'string'
    || typeof s.embeddingResNormsB64 !== 'string'
  ) {
    return false;
  }
  if (typeof s.resCorr !== 'number' || !Number.isFinite(s.resCorr) || s.resCorr < 0 || s.resCorr > 1) {
    return false;
  }
  const expectedLinear = numClasses * (s.dim as number);
  if (!Array.isArray(s.linearWeights) || s.linearWeights.length !== expectedLinear) return false;
  if (!s.linearWeights.every((x) => typeof x === 'number' && Number.isFinite(x))) return false;
  if (!Array.isArray(s.linearBiases) || s.linearBiases.length !== numClasses) return false;
  if (!s.linearBiases.every((x) => typeof x === 'number' && Number.isFinite(x))) return false;
  if (!Array.isArray(s.prototypes) || s.prototypes.length !== expectedLinear) return false;
  if (!s.prototypes.every((x) => typeof x === 'number' && Number.isFinite(x))) return false;
  return true;
}

function validateUncached(artifact: unknown): artifact is IntentModelArtifact {
  if (!artifact || typeof artifact !== 'object') return false;
  const obj = artifact as Record<string, unknown>;
  if (obj.schemaVersion !== 2 && obj.schemaVersion !== 3) return false;
  if (typeof obj.modelId !== 'string' || !obj.modelId) return false;
  if (!Array.isArray(obj.labels) || obj.labels.length < 2) return false;
  if (!obj.labels.every((l) => typeof l === 'string' && ALLOWED_LABELS.has(l))) return false;
  if (!Array.isArray(obj.vocab) || !Array.isArray(obj.idf)) return false;
  if (obj.vocab.length !== obj.idf.length) return false;
  if (!obj.vocab.every((v) => typeof v === 'string')) return false;
  if (!obj.idf.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0)) return false;
  if (!Array.isArray(obj.biases) || obj.biases.length !== obj.labels.length) return false;
  if (!obj.biases.every((b) => typeof b === 'number' && Number.isFinite(b))) return false;
  if (!Array.isArray(obj.weights) || obj.weights.length % 3 !== 0) return false;

  const numClasses = obj.labels.length;
  const numFeats = obj.vocab.length;
  for (let i = 0; i < obj.weights.length; i += 3) {
    const c = obj.weights[i];
    const f = obj.weights[i + 1];
    const w = obj.weights[i + 2];
    if (typeof c !== 'number' || !Number.isInteger(c) || c < 0 || c >= numClasses) return false;
    if (typeof f !== 'number' || !Number.isInteger(f) || f < 0 || f >= numFeats) return false;
    if (typeof w !== 'number' || !Number.isFinite(w)) return false;
  }

  const fusion = obj.fusion as Record<string, unknown> | undefined;
  if (!fusion || typeof fusion !== 'object') return false;
  const fNums = [
    fusion.lexicalWeight,
    fusion.semanticWeight,
    fusion.transformerWeight ?? 0,
    fusion.prototypeWeight,
    fusion.temperature,
  ];
  if (!fNums.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  if ((fusion.temperature as number) <= 0) return false;
  if ((fusion.lexicalWeight as number) !== 0 && obj.vocab.length === 0) return false;

  const th = obj.thresholds as Record<string, unknown> | undefined;
  if (!th || typeof th !== 'object') return false;
  const nums = [th.minConfidence, th.minMargin, th.maxOosProb, th.maxChars, th.maxTokens];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  if ((th.maxChars as number) <= 0 || (th.maxTokens as number) <= 0) return false;
  if (th.maxEnergy !== undefined && (typeof th.maxEnergy !== 'number' || !Number.isFinite(th.maxEnergy))) return false;
  if (th.minProtoSim !== undefined && (typeof th.minProtoSim !== 'number' || !Number.isFinite(th.minProtoSim))) return false;

  if (obj.semantic !== undefined && !validateSemanticUncached(obj.semantic, numClasses)) {
    return false;
  }
  if (obj.transformer !== undefined && !validateMiniTransformerConfig(obj.transformer, numClasses)) {
    return false;
  }
  if (obj.vocab.length === 0 && obj.semantic === undefined && obj.transformer === undefined) {
    return false;
  }
  return true;
}

function decodeSemantic(sem: SemanticSubspaceModel): DecodedSemantic | null {
  try {
    const pieceScoreBytes = decodeBase64ToBytes(sem.pieceScoresB64);
    const pieceScores = bytesToInt16Array(pieceScoreBytes);
    if (pieceScores.length !== sem.pieces.length) return null;

    const embBytes = decodeBase64ToBytes(sem.embeddingsInt8B64);
    if (embBytes.byteLength !== sem.pieces.length * sem.dim) return null;
    const embeddings = new Int8Array(embBytes.buffer, embBytes.byteOffset, embBytes.byteLength);

    const scaleBytes = decodeBase64ToBytes(sem.embeddingScalesB64);
    const scalesU16 = bytesToUint16Array(scaleBytes);
    if (scalesU16.length !== sem.pieces.length) return null;
    const scales = new Float32Array(scalesU16.length);
    for (let i = 0; i < scalesU16.length; i += 1) {
      scales[i] = scalesU16[i]! / 1000;
    }

    const resBytes = decodeBase64ToBytes(sem.embeddingResNormsB64);
    const resU16 = bytesToUint16Array(resBytes);
    if (resU16.length !== sem.pieces.length) return null;
    const resNorms = new Float32Array(resU16.length);
    for (let i = 0; i < resU16.length; i += 1) {
      resNorms[i] = resU16[i]! / 1000;
    }

    const tokenizer = buildUnigramTokenizer(sem.pieces, pieceScores, sem.maxPieceLen);
    return {
      dim: sem.dim,
      tokenizer,
      embeddings,
      scales,
      resNorms,
      resCorr: sem.resCorr,
      linearWeights: Float32Array.from(sem.linearWeights),
      linearBiases: Float32Array.from(sem.linearBiases),
      prototypes: Float32Array.from(sem.prototypes),
    };
  } catch {
    return null;
  }
}

function buildLookup(artifact: IntentModelArtifact): CachedArtifact {
  const vocabMap = new Map<string, IndexEntry>();
  for (let i = 0; i < artifact.vocab.length; i += 1) {
    vocabMap.set(artifact.vocab[i]!, { vocabIndex: i, idf: artifact.idf[i]! });
  }
  const classWeightsByFeature = new Map<number, number[]>();
  for (let i = 0; i < artifact.weights.length; i += 3) {
    const c = artifact.weights[i]!;
    const f = artifact.weights[i + 1]!;
    const w = artifact.weights[i + 2]!;
    let list = classWeightsByFeature.get(f);
    if (!list) {
      list = [];
      classWeightsByFeature.set(f, list);
    }
    list.push(c, w);
  }
  let semantic: DecodedSemantic | null = null;
  if (artifact.semantic) {
    semantic = decodeSemantic(artifact.semantic);
    if (!semantic) return { valid: false };
  }
  let transformer: DecodedMiniTransformer | null = null;
  if (artifact.transformer) {
    transformer = decodeMiniTransformer(artifact.transformer, artifact.labels.length);
    if (!transformer) return { valid: false };
  }
  return { valid: true, vocabMap, classWeightsByFeature, semantic, transformer };
}

function getValidatedLookup(artifact: unknown): CachedArtifact | null {
  if (!artifact || typeof artifact !== 'object') return null;
  const cached = artifactCache.get(artifact);
  if (cached) return cached.valid ? cached : null;
  if (!validateUncached(artifact)) {
    artifactCache.set(artifact, { valid: false });
    return null;
  }
  const built = buildLookup(artifact);
  artifactCache.set(artifact, built);
  return built.valid ? built : null;
}

/** Runtime schema validator for untrusted/imported JSON model artifacts. */
export function validateIntentModelArtifact(artifact: unknown): artifact is IntentModelArtifact {
  return getValidatedLookup(artifact) !== null;
}

function encodeSemanticVector(text: string, sem: DecodedSemantic): Float32Array | null {
  const tokenIds = tokenizeUnigram(text, sem.tokenizer);
  if (tokenIds.length === 0) return null;

  const { dim, embeddings, scales, resNorms, resCorr } = sem;
  const vec = new Float32Array(dim);
  let used = 0;
  let resSum = 0;
  let resSqSum = 0;
  for (let t = 0; t < tokenIds.length; t += 1) {
    const id = tokenIds[t]!;
    const scale = scales[id]!;
    const res = resNorms[id]!;
    if (scale === 0 && res === 0) continue;
    const base = id * dim;
    if (scale > 0) {
      for (let d = 0; d < dim; d += 1) {
        vec[d]! += (embeddings[base + d]! / 127) * scale;
      }
    }
    resSum += res;
    resSqSum += res * res;
    used += 1;
  }
  if (used === 0) return null;

  // Reconstruct full 256-dim sentence L2 norm via Pythagoras + correlated orthogonal residual term:
  // ||e_perp||^2 ~= (1/L^2) * sum(r_t^2) + resCorr * ((sum(r_t)/L)^2 - (1/L^2) * sum(r_t^2))
  let projNormSq = 0;
  for (let d = 0; d < dim; d += 1) {
    const v = vec[d]! / used;
    vec[d] = v;
    projNormSq += v * v;
  }
  const diagTerm = resSqSum / (used * used);
  const meanRes = resSum / used;
  const crossTerm = Math.max(0, meanRes * meanRes - diagTerm);
  const approxFullNormSq = projNormSq + diagTerm + resCorr * crossTerm;
  if (approxFullNormSq <= 1e-12) return null;
  const inv = 1 / Math.sqrt(approxFullNormSq);
  for (let d = 0; d < dim; d += 1) {
    vec[d]! *= inv;
  }
  return vec;
}

function buildIntentFromLabel(
  label: SafeFallbackIntentLabel,
  tokens: readonly string[],
): AssistantIntent | null {
  switch (label) {
    case 'navigate:today':
      return { kind: 'navigate', destination: 'today' };
    case 'navigate:visits':
      return { kind: 'navigate', destination: 'visits' };
    case 'navigate:claim':
      return { kind: 'navigate', destination: 'claim' };
    case 'next_due':
      return { kind: 'next_due' };
    case 'remaining_visits':
      return { kind: 'remaining_visits' };
    case 'daily_briefing':
      return { kind: 'daily_briefing' };
    case 'claim_count':
      return { kind: 'claim_count' };
    case 'claim_blockers':
      return { kind: 'claim_blockers' };
    case 'correction_tasks':
      return { kind: 'correction_tasks' };
    case 'follow_up_summary:all':
      return { kind: 'follow_up_summary', filter: 'all' };
    case 'follow_up_summary:overdue':
      return { kind: 'follow_up_summary', filter: 'overdue' };
    case 'follow_up_summary:today':
      return { kind: 'follow_up_summary', filter: 'today' };
    case 'follow_up_summary:upcoming':
      return { kind: 'follow_up_summary', filter: 'upcoming' };
    case 'cancel':
      return { kind: 'cancel' };
    case 'patient_memory': {
      const query = extractEntityQueryForIntent(tokens, 'patient_memory');
      return query ? { kind: 'patient_memory', query } : null;
    }
    case 'select_patient': {
      const query = extractEntityQueryForIntent(tokens, 'select_patient');
      return query ? { kind: 'select_patient', query } : null;
    }
    case 'open_correction': {
      const beneficiaryQuery = extractEntityQueryForIntent(tokens, 'open_correction');
      return beneficiaryQuery ? { kind: 'open_correction', beneficiaryQuery } : null;
    }
  }
}

/**
 * Pure, bounded, fail-safe dual-branch multilingual intent scorer.
 * Combines:
 * 1. Cross-script phonetic sublinear TF-IDF + NBSVM logistic regression
 * 2. Distilled BGE-M3 / Potion static semantic encoder + cosine prototypes
 * 3. Temperature scaling + energy/prototype-similarity OOS rejection
 */
export function scoreIntentModel(
  normalizedText: string,
  tokens: readonly string[],
  artifact: unknown,
): NluIntentPrediction {
  const lookup = getValidatedLookup(artifact);
  if (!lookup || !lookup.vocabMap || !lookup.classWeightsByFeature) {
    return {
      status: 'invalid_model',
      confidence: 0,
      margin: 0,
      oosProbability: 1,
      reason: 'INVALID_ARTIFACT',
    };
  }

  const typed = artifact as IntentModelArtifact;
  const { thresholds, labels, biases, fusion } = typed;
  if (!normalizedText.trim() || tokens.length === 0) {
    return { status: 'abstain', confidence: 0, margin: 0, oosProbability: 1, reason: 'EMPTY_INPUT' };
  }
  if (normalizedText.length > thresholds.maxChars || tokens.length > thresholds.maxTokens) {
    return { status: 'abstain', confidence: 0, margin: 0, oosProbability: 1, reason: 'INPUT_TOO_LONG' };
  }
  if (CLINICAL_BP_READING_RE.test(normalizedText) || CLINICAL_FOLLOW_UP_DICTATION_RE.test(normalizedText)) {
    return { status: 'abstain', confidence: 0, margin: 0, oosProbability: 1, reason: 'CLINICAL_READING_GUARD' };
  }
  if (SAVE_OR_SUBMIT_PARAPHRASE_RE.test(normalizedText)) {
    return { status: 'abstain', confidence: 0, margin: 0, oosProbability: 1, reason: 'OUT_OF_SCOPE' };
  }

  const repairedText = repairHindiAsrForAssistant(normalizedText);
  const repairedTokens = repairedText ? repairedText.split(/\s+/).filter(Boolean) : tokens;

  const numClasses = labels.length;
  const fusedLogits = new Float64Array(numClasses);

  // Branch A: Cross-script phonetic sublinear TF-IDF + NBSVM
  const tfFeatures = extractIntentFeatures(repairedTokens);
  let matchedLexical = 0;
  if (fusion.lexicalWeight !== 0 && tfFeatures.size > 0) {
    const lexLogits = new Float64Array(biases);
    const { vocabMap, classWeightsByFeature } = lookup;
    for (const [feat, tfVal] of tfFeatures.entries()) {
      const entry = vocabMap.get(feat);
      if (!entry) continue;
      matchedLexical += 1;
      const x = tfVal * entry.idf;
      const postings = classWeightsByFeature.get(entry.vocabIndex);
      if (!postings) continue;
      for (let i = 0; i < postings.length; i += 2) {
        lexLogits[postings[i]!]! += x * postings[i + 1]!;
      }
    }
    if (matchedLexical > 0) {
      for (let c = 0; c < numClasses; c += 1) {
        fusedLogits[c]! += fusion.lexicalWeight * lexLogits[c]!;
      }
    }
  }

  // Branch B: Distilled BGE-M3 / Potion static semantic encoder + cosine prototypes
  let hasSemanticSignal = false;
  let maxSupportedProtoSim = Number.NEGATIVE_INFINITY;
  if (lookup.semantic && (fusion.semanticWeight !== 0 || fusion.prototypeWeight !== 0)) {
    const sem = lookup.semantic;
    const emb = encodeSemanticVector(repairedText, sem);
    if (emb) {
      hasSemanticSignal = true;
      const { dim, linearWeights, linearBiases, prototypes } = sem;
      for (let c = 0; c < numClasses; c += 1) {
        const rowOffset = c * dim;
        let lin = linearBiases[c]!;
        let proto = 0;
        for (let d = 0; d < dim; d += 1) {
          const e = emb[d]!;
          lin += linearWeights[rowOffset + d]! * e;
          proto += prototypes[rowOffset + d]! * e;
        }
        fusedLogits[c]! += fusion.semanticWeight * lin + fusion.prototypeWeight * proto;
        if (labels[c] !== 'out_of_scope' && proto > maxSupportedProtoSim) {
          maxSupportedProtoSim = proto;
        }
      }
    }
  }

  // Branch C: Distilled pure-TS INT8 Contextual Mini-Transformer
  const transformerWeight = fusion.transformerWeight ?? 0;
  let hasTransformerSignal = false;
  if (lookup.transformer && (transformerWeight !== 0 || (!hasSemanticSignal && fusion.prototypeWeight !== 0))) {
    const tfOut = runMiniTransformer(repairedText, lookup.transformer);
    if (tfOut) {
      hasTransformerSignal = true;
      for (let c = 0; c < numClasses; c += 1) {
        const proto = tfOut.protoSims[c]!;
        fusedLogits[c]! += transformerWeight * tfOut.logits[c]!;
        if (!hasSemanticSignal && fusion.prototypeWeight !== 0) {
          fusedLogits[c]! += fusion.prototypeWeight * proto;
        }
        if (labels[c] !== 'out_of_scope' && proto > maxSupportedProtoSim) {
          maxSupportedProtoSim = proto;
        }
      }
    }
  }

  const hasNeuralSignal = hasSemanticSignal || hasTransformerSignal;
  if (matchedLexical === 0 && !hasNeuralSignal) {
    return { status: 'abstain', confidence: 0, margin: 0, oosProbability: 1, reason: 'NO_SIGNAL' };
  }

  // Temperature-scaled softmax & supported-class Helmholtz free energy
  const invTemp = 1 / fusion.temperature;
  let maxScaled = Number.NEGATIVE_INFINITY;
  let maxSupScaled = Number.NEGATIVE_INFINITY;
  for (let c = 0; c < numClasses; c += 1) {
    const s = fusedLogits[c]! * invTemp;
    if (s > maxScaled) maxScaled = s;
    if (labels[c] !== 'out_of_scope' && s > maxSupScaled) maxSupScaled = s;
  }

  const probs = new Float64Array(numClasses);
  let sumExp = 0;
  let sumSupExp = 0;
  for (let c = 0; c < numClasses; c += 1) {
    const s = fusedLogits[c]! * invTemp;
    const e = Math.exp(s - maxScaled);
    probs[c] = e;
    sumExp += e;
    if (labels[c] !== 'out_of_scope') {
      sumSupExp += Math.exp(s - maxSupScaled);
    }
  }
  for (let c = 0; c < numClasses; c += 1) {
    probs[c]! /= sumExp;
  }

  const energy = -fusion.temperature * (maxSupScaled + Math.log(Math.max(1e-12, sumSupExp)));

  let oosProb = 0;
  let bestIdx = -1;
  let bestProb = -1;
  let secondProb = 0;

  for (let i = 0; i < numClasses; i += 1) {
    const label: NluIntentLabel = labels[i]!;
    const p = probs[i]!;
    if (label === 'out_of_scope') {
      oosProb = p;
    }
    if (p > bestProb) {
      secondProb = Math.max(0, bestProb);
      bestProb = p;
      bestIdx = i;
    } else if (p > secondProb) {
      secondProb = p;
    }
  }

  const bestLabel = labels[bestIdx];
  const margin = Math.max(0, bestProb - secondProb);
  const protoSimOut = hasNeuralSignal ? maxSupportedProtoSim : undefined;

  if (!bestLabel || bestLabel === 'out_of_scope' || !SAFE_LABELS.has(bestLabel)) {
    return {
      status: 'abstain',
      confidence: bestProb,
      margin,
      oosProbability: oosProb,
      energy,
      ...(protoSimOut !== undefined ? { maxProtoSim: protoSimOut } : {}),
      reason: 'OUT_OF_SCOPE',
    };
  }

  if (
    bestProb < thresholds.minConfidence
    || margin < thresholds.minMargin
    || oosProb > thresholds.maxOosProb
    || (thresholds.maxEnergy !== undefined && energy > thresholds.maxEnergy)
    || (thresholds.minProtoSim !== undefined && hasNeuralSignal && maxSupportedProtoSim < thresholds.minProtoSim)
  ) {
    return {
      status: 'abstain',
      confidence: bestProb,
      margin,
      oosProbability: oosProb,
      energy,
      ...(protoSimOut !== undefined ? { maxProtoSim: protoSimOut } : {}),
      reason: 'BELOW_CALIBRATED_THRESHOLD',
    };
  }

  const safeLabel = bestLabel as SafeFallbackIntentLabel;
  const intent = buildIntentFromLabel(safeLabel, repairedTokens);
  if (!intent) {
    return {
      status: 'abstain',
      confidence: bestProb,
      margin,
      oosProbability: oosProb,
      energy,
      ...(protoSimOut !== undefined ? { maxProtoSim: protoSimOut } : {}),
      reason: 'MISSING_ENTITY_SLOT',
    };
  }

  return {
    status: 'accepted',
    label: safeLabel,
    intent,
    confidence: bestProb,
    margin,
    oosProbability: oosProb,
    energy,
    ...(protoSimOut !== undefined ? { maxProtoSim: protoSimOut } : {}),
  };
}
