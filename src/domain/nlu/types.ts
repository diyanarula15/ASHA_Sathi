import type { AssistantIntent } from '../assistant';

export const SAFE_FALLBACK_LABELS = [
  'navigate:today',
  'navigate:visits',
  'navigate:claim',
  'next_due',
  'remaining_visits',
  'daily_briefing',
  'claim_count',
  'claim_blockers',
  'correction_tasks',
  'open_correction',
  'follow_up_summary:all',
  'follow_up_summary:overdue',
  'follow_up_summary:today',
  'follow_up_summary:upcoming',
  'patient_memory',
  'select_patient',
  'cancel',
] as const;

export type SafeFallbackIntentLabel = (typeof SAFE_FALLBACK_LABELS)[number];
export type NluIntentLabel = SafeFallbackIntentLabel | 'out_of_scope';

export type IntentModelThresholds = Readonly<{
  minConfidence: number;
  minMargin: number;
  maxOosProb: number;
  maxChars: number;
  maxTokens: number;
  maxEnergy?: number;
  minProtoSim?: number;
}>;

export type BranchFusionConfig = Readonly<{
  lexicalWeight: number;
  semanticWeight: number;
  transformerWeight?: number;
  prototypeWeight: number;
  temperature: number;
}>;

export type PackedQLinear = Readonly<{
  rows: number;
  cols: number;
  /** Row-major Int8Array [rows * cols], base64-encoded. */
  q: string;
  /** Little-endian Float32Array [rows] per-row quantization scales, base64-encoded. */
  s: string;
  /** Optional little-endian Float32Array [rows] bias vector, base64-encoded. */
  b?: string;
}>;

export type PackedLayerNorm = Readonly<{
  /** Little-endian Float32Array [dModel] gamma weights, base64-encoded. */
  g: string;
  /** Little-endian Float32Array [dModel] beta biases, base64-encoded. */
  b: string;
}>;

export type PackedTransformerBlock = Readonly<{
  ln1: PackedLayerNorm;
  qkv: PackedQLinear;
  outProj: PackedQLinear;
  ln2: PackedLayerNorm;
  ff1: PackedQLinear;
  ff2: PackedQLinear;
}>;

/**
 * Compact pure-TypeScript INT8 Contextual Mini-Transformer distilled offline from
 * Hindi-Hinglish pretrained teachers (`multilingual-e5-small` + `hing-mbert`) over
 * real Hindi/Hinglish conversational corpora.
 */
export type MiniTransformerModel = Readonly<{
  architecture: 'albert_preln_mini_transformer_int8';
  vocabSize: number;
  embDim: number;
  dModel: number;
  nHeads: number;
  dFf: number;
  nLayers: number;
  maxLen: number;
  maxPieceLen: number;
  pieces: readonly string[];
  scoresI16: string;
  embTable: PackedQLinear;
  embProj: PackedQLinear;
  posEmb: string;
  embLn: PackedLayerNorm;
  blocks: readonly PackedTransformerBlock[];
  finalLn: PackedLayerNorm;
  poolW: string;
  poolB: number;
  poolProj: PackedQLinear;
  clsHead: PackedQLinear;
  prototypes: string;
}>;

/**
 * Compact INT8-quantized, language-filtered semantic subspace distilled offline from
 * MIT-licensed `minishlab/potion-multilingual-128M` (derived from `BAAI/bge-m3`).
 */
export type SemanticSubspaceModel = Readonly<{
  teacherModelId: string;
  teacherRevision: string;
  teacherLicense: string;
  dim: number;
  maxPieceLen: number;
  pieces: readonly string[];
  /** Little-endian Int16Array of SentencePiece Unigram log-probs * 100, base64-encoded. */
  pieceScoresB64: string;
  /** Row-major Int8Array [pieces.length * dim], base64-encoded. */
  embeddingsInt8B64: string;
  /** Little-endian Uint16Array [pieces.length] of per-token scale * 1000, base64-encoded. */
  embeddingScalesB64: string;
  /** Little-endian Uint16Array [pieces.length] of orthogonal 256-dim residual norm * 1000, base64-encoded. */
  embeddingResNormsB64: string;
  /** Average pairwise cosine correlation of orthogonal 256-dim token residuals (fitted on train). */
  resCorr: number;
  /** Row-major [numClasses * dim] linear semantic head weights. */
  linearWeights: readonly number[];
  /** [numClasses] linear semantic head biases. */
  linearBiases: readonly number[];
  /** Row-major [numClasses * dim] L2-normalized semantic class prototypes. */
  prototypes: readonly number[];
}>;

/**
 * Compact dual-branch intent model artifact:
 * - Lexical branch: cross-script phonetic sublinear TF-IDF + NBSVM logistic regression
 *   with flat packed `[classIdx, featIdx, weight, ...]` sparse triples.
 * - Semantic branch (optional): distilled BGE-M3 / Potion static subspace + cosine prototypes.
 */
export type IntentModelArtifact = Readonly<{
  schemaVersion: 2 | 3;
  modelId: string;
  trainedAt: string;
  datasetHash: string;
  labels: readonly NluIntentLabel[];
  vocab: readonly string[];
  idf: readonly number[];
  biases: readonly number[];
  weights: readonly number[];
  fusion: BranchFusionConfig;
  thresholds: IntentModelThresholds;
  semantic?: SemanticSubspaceModel;
  transformer?: MiniTransformerModel;
}>;

export type NluIntentPrediction = Readonly<{
  status: 'accepted' | 'abstain' | 'invalid_model';
  label?: SafeFallbackIntentLabel;
  intent?: AssistantIntent;
  confidence: number;
  margin: number;
  oosProbability: number;
  energy?: number;
  maxProtoSim?: number;
  reason?: string;
}>;
