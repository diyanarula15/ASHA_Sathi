/**
 * Zero-dependency pure-TypeScript INT8 Contextual Mini-Transformer runtime.
 *
 * Implements an ALBERT-factorized Pre-LayerNorm Multi-Head Self-Attention encoder
 * with Attention+CLS pooling, exact tanh-GELU, and per-row INT8 weight dequantization.
 * Runs 100% offline in browser & Node.js with zero external libraries or WASM blobs.
 */

import type { MiniTransformerModel, PackedLayerNorm, PackedQLinear } from './types';
import {
  bytesToFloat32Array,
  bytesToInt16Array,
  decodeBase64ToBytes,
} from './unigram';

const SPACE_MARK = '\u2581';
const UNK_PENALTY = -22.0;
const SQRT_2_OVER_PI = Math.sqrt(2 / Math.PI);

type DecodedLinear = Readonly<{
  rows: number;
  cols: number;
  w: Float32Array;
  b: Float32Array | null;
}>;

type DecodedLn = Readonly<{
  g: Float32Array;
  b: Float32Array;
}>;

type DecodedBlock = Readonly<{
  ln1: DecodedLn;
  qkv: DecodedLinear;
  outProj: DecodedLinear;
  ln2: DecodedLn;
  ff1: DecodedLinear;
  ff2: DecodedLinear;
}>;

export type DecodedMiniTransformer = Readonly<{
  vocabSize: number;
  embDim: number;
  dModel: number;
  nHeads: number;
  headDim: number;
  dFf: number;
  nLayers: number;
  maxLen: number;
  maxPieceLen: number;
  numClasses: number;
  vocabMap: ReadonlyMap<string, { id: number; score: number }>;
  embTableQ: Int8Array;
  embTableScales: Float32Array;
  embProj: DecodedLinear;
  posEmb: Float32Array;
  embLn: DecodedLn;
  blocks: readonly DecodedBlock[];
  finalLn: DecodedLn;
  poolW: Float32Array;
  poolB: number;
  poolProj: DecodedLinear;
  clsHead: DecodedLinear;
  prototypes: Float32Array;
}>;

export type MiniTransformerOutput = Readonly<{
  logits: Float32Array;
  emb: Float32Array;
  protoSims: Float32Array;
  tokenIds: readonly number[];
}>;

/** Exact mirror of `normalize_for_transformer` in `scripts/nlu/train_mini_transformer.py`. */
export function normalizeForTransformer(text: string): string {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/follow[\s-]+up(s?)/g, 'follow up$1')
    .replace(/फॉलो[\s-]+अप/g, 'फॉलो अप')
    .replace(/[।.,!?;:()"'`~@#$%^&*+=[\]{}<>|\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function validateQLinearShape(obj: unknown, expRows?: number, expCols?: number): obj is PackedQLinear {
  if (!obj || typeof obj !== 'object') return false;
  const o = obj as Record<string, unknown>;
  if (typeof o.rows !== 'number' || !Number.isInteger(o.rows) || o.rows <= 0) return false;
  if (typeof o.cols !== 'number' || !Number.isInteger(o.cols) || o.cols <= 0) return false;
  if (expRows !== undefined && o.rows !== expRows) return false;
  if (expCols !== undefined && o.cols !== expCols) return false;
  if (typeof o.q !== 'string' || typeof o.s !== 'string') return false;
  if (o.b !== undefined && typeof o.b !== 'string') return false;
  return true;
}

function validateLnShape(obj: unknown): obj is PackedLayerNorm {
  if (!obj || typeof obj !== 'object') return false;
  const o = obj as Record<string, unknown>;
  return typeof o.g === 'string' && typeof o.b === 'string';
}

export function validateMiniTransformerConfig(raw: unknown, numClasses: number): raw is MiniTransformerModel {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Record<string, unknown>;
  if (m.architecture !== 'albert_preln_mini_transformer_int8') return false;
  const ints = [m.vocabSize, m.embDim, m.dModel, m.nHeads, m.dFf, m.nLayers, m.maxLen, m.maxPieceLen];
  if (!ints.every((v) => typeof v === 'number' && Number.isInteger(v) && (v as number) > 0)) return false;
  const vocabSize = m.vocabSize as number;
  const embDim = m.embDim as number;
  const dModel = m.dModel as number;
  const nHeads = m.nHeads as number;
  const dFf = m.dFf as number;
  const nLayers = m.nLayers as number;
  if (dModel % nHeads !== 0 || nLayers > 12 || dModel > 512) return false;
  if (!Array.isArray(m.pieces) || m.pieces.length !== vocabSize - 2) return false;
  if (!m.pieces.every((p) => typeof p === 'string' && p.length > 0)) return false;
  if (typeof m.scoresI16 !== 'string' || typeof m.posEmb !== 'string') return false;
  if (typeof m.poolW !== 'string' || typeof m.poolB !== 'number' || !Number.isFinite(m.poolB)) return false;
  if (typeof m.prototypes !== 'string') return false;
  if (!validateQLinearShape(m.embTable, vocabSize, embDim)) return false;
  if (!validateQLinearShape(m.embProj, dModel, embDim)) return false;
  if (!validateLnShape(m.embLn) || !validateLnShape(m.finalLn)) return false;
  if (!validateQLinearShape(m.poolProj, dModel, 2 * dModel)) return false;
  if (!validateQLinearShape(m.clsHead, numClasses, dModel)) return false;
  if (!Array.isArray(m.blocks) || m.blocks.length !== nLayers) return false;
  for (const blk of m.blocks) {
    if (!blk || typeof blk !== 'object') return false;
    const b = blk as Record<string, unknown>;
    if (!validateLnShape(b.ln1) || !validateLnShape(b.ln2)) return false;
    if (!validateQLinearShape(b.qkv, 3 * dModel, dModel)) return false;
    if (!validateQLinearShape(b.outProj, dModel, dModel)) return false;
    if (!validateQLinearShape(b.ff1, dFf, dModel)) return false;
    if (!validateQLinearShape(b.ff2, dModel, dFf)) return false;
  }
  return true;
}

function decodeQLinear(packed: PackedQLinear): DecodedLinear | null {
  const qBytes = decodeBase64ToBytes(packed.q);
  if (qBytes.byteLength !== packed.rows * packed.cols) return null;
  const q = new Int8Array(qBytes.buffer, qBytes.byteOffset, qBytes.byteLength);
  const s = bytesToFloat32Array(decodeBase64ToBytes(packed.s));
  if (s.length !== packed.rows) return null;
  let b: Float32Array | null = null;
  if (packed.b !== undefined) {
    b = bytesToFloat32Array(decodeBase64ToBytes(packed.b));
    if (b.length !== packed.rows) return null;
  }
  const w = new Float32Array(packed.rows * packed.cols);
  for (let r = 0; r < packed.rows; r += 1) {
    const scale = s[r]!;
    const off = r * packed.cols;
    for (let c = 0; c < packed.cols; c += 1) {
      w[off + c] = q[off + c]! * scale;
    }
  }
  return { rows: packed.rows, cols: packed.cols, w, b };
}

function decodeLn(packed: PackedLayerNorm, dModel: number): DecodedLn | null {
  const g = bytesToFloat32Array(decodeBase64ToBytes(packed.g));
  const b = bytesToFloat32Array(decodeBase64ToBytes(packed.b));
  if (g.length !== dModel || b.length !== dModel) return null;
  return { g, b };
}

export function decodeMiniTransformer(
  model: MiniTransformerModel,
  numClasses: number,
): DecodedMiniTransformer | null {
  try {
    const scores = bytesToInt16Array(decodeBase64ToBytes(model.scoresI16));
    if (scores.length !== model.pieces.length) return null;

    // Pieces map to token IDs 2..(pieces.length + 1); 0=[PAD], 1=[CLS]
    const vocabMap = new Map<string, { id: number; score: number }>();
    for (let i = 0; i < model.pieces.length; i += 1) {
      vocabMap.set(model.pieces[i]!, { id: i + 2, score: scores[i]! / 100 });
    }

    const embQBytes = decodeBase64ToBytes(model.embTable.q);
    if (embQBytes.byteLength !== model.vocabSize * model.embDim) return null;
    const embTableQ = new Int8Array(embQBytes.buffer, embQBytes.byteOffset, embQBytes.byteLength);
    const embTableScales = bytesToFloat32Array(decodeBase64ToBytes(model.embTable.s));
    if (embTableScales.length !== model.vocabSize) return null;

    const embProj = decodeQLinear(model.embProj);
    const posEmb = bytesToFloat32Array(decodeBase64ToBytes(model.posEmb));
    const embLn = decodeLn(model.embLn, model.dModel);
    const finalLn = decodeLn(model.finalLn, model.dModel);
    const poolW = bytesToFloat32Array(decodeBase64ToBytes(model.poolW));
    const poolProj = decodeQLinear(model.poolProj);
    const clsHead = decodeQLinear(model.clsHead);
    const prototypes = bytesToFloat32Array(decodeBase64ToBytes(model.prototypes));

    if (
      !embProj
      || !embLn
      || !finalLn
      || !poolProj
      || !clsHead
      || posEmb.length !== model.maxLen * model.dModel
      || poolW.length !== model.dModel
      || prototypes.length !== numClasses * model.dModel
    ) {
      return null;
    }

    const blocks: DecodedBlock[] = [];
    for (const b of model.blocks) {
      const ln1 = decodeLn(b.ln1, model.dModel);
      const qkv = decodeQLinear(b.qkv);
      const outProj = decodeQLinear(b.outProj);
      const ln2 = decodeLn(b.ln2, model.dModel);
      const ff1 = decodeQLinear(b.ff1);
      const ff2 = decodeQLinear(b.ff2);
      if (!ln1 || !qkv || !outProj || !ln2 || !ff1 || !ff2) return null;
      blocks.push({ ln1, qkv, outProj, ln2, ff1, ff2 });
    }

    return {
      vocabSize: model.vocabSize,
      embDim: model.embDim,
      dModel: model.dModel,
      nHeads: model.nHeads,
      headDim: model.dModel / model.nHeads,
      dFf: model.dFf,
      nLayers: model.nLayers,
      maxLen: model.maxLen,
      maxPieceLen: model.maxPieceLen,
      numClasses,
      vocabMap,
      embTableQ,
      embTableScales,
      embProj,
      posEmb,
      embLn,
      blocks,
      finalLn,
      poolW,
      poolB: model.poolB,
      poolProj,
      clsHead,
      prototypes,
    };
  } catch {
    return null;
  }
}

export function tokenizeForMiniTransformer(text: string, model: DecodedMiniTransformer): number[] {
  const norm = normalizeForTransformer(text);
  if (!norm) return [1];
  const surface = `${SPACE_MARK}${norm.replace(/\s+/g, SPACE_MARK)}`;
  const n = surface.length;
  const bestScore = new Float64Array(n + 1);
  bestScore.fill(Number.NEGATIVE_INFINITY);
  bestScore[0] = 0;
  const prevPos = new Int32Array(n + 1);
  const bestId = new Int32Array(n + 1);
  bestId.fill(-1);

  const { vocabMap, maxPieceLen, maxLen } = model;
  for (let i = 0; i < n; i += 1) {
    const cur = bestScore[i]!;
    if (cur === Number.NEGATIVE_INFINITY) continue;
    const limit = Math.min(n, i + maxPieceLen);
    let matched = false;
    for (let end = i + 1; end <= limit; end += 1) {
      const entry = vocabMap.get(surface.slice(i, end));
      if (!entry) continue;
      matched = true;
      const cand = cur + entry.score;
      if (cand > bestScore[end]!) {
        bestScore[end] = cand;
        prevPos[end] = i;
        bestId[end] = entry.id;
      }
    }
    if (!matched) {
      const cand = cur + UNK_PENALTY;
      if (cand > bestScore[i + 1]!) {
        bestScore[i + 1] = cand;
        prevPos[i + 1] = i;
        bestId[i + 1] = -1;
      }
    }
  }

  const ids: number[] = [];
  let pos = n;
  while (pos > 0) {
    const tid = bestId[pos]!;
    if (tid >= 0) ids.push(tid);
    pos = prevPos[pos]!;
  }
  ids.reverse();
  if (ids.length > maxLen - 1) {
    ids.length = maxLen - 1;
  }
  return [1, ...ids];
}

function layerNormTokens(
  x: Float32Array,
  T: number,
  D: number,
  ln: DecodedLn,
  out: Float32Array,
): void {
  const { g, b } = ln;
  for (let t = 0; t < T; t += 1) {
    const off = t * D;
    let mean = 0;
    for (let d = 0; d < D; d += 1) {
      mean += x[off + d]!;
    }
    mean /= D;
    let varSum = 0;
    for (let d = 0; d < D; d += 1) {
      const diff = x[off + d]! - mean;
      varSum += diff * diff;
    }
    const invStd = 1 / Math.sqrt(varSum / D + 1e-5);
    for (let d = 0; d < D; d += 1) {
      out[off + d] = (x[off + d]! - mean) * invStd * g[d]! + b[d]!;
    }
  }
}

function linearTokens(
  x: Float32Array,
  T: number,
  lin: DecodedLinear,
  out: Float32Array,
  addResidual: boolean,
): void {
  const { rows, cols, w, b } = lin;
  for (let t = 0; t < T; t += 1) {
    const xOff = t * cols;
    const oOff = t * rows;
    for (let r = 0; r < rows; r += 1) {
      const wOff = r * cols;
      let acc = b ? b[r]! : 0;
      for (let c = 0; c < cols; c += 1) {
        acc += x[xOff + c]! * w[wOff + c]!;
      }
      if (addResidual) {
        out[oOff + r]! += acc;
      } else {
        out[oOff + r] = acc;
      }
    }
  }
}

function geluTanhInPlace(buf: Float32Array, len: number): void {
  for (let i = 0; i < len; i += 1) {
    const x = buf[i]!;
    const inner = SQRT_2_OVER_PI * (x + 0.044715 * x * x * x);
    buf[i] = 0.5 * x * (1 + Math.tanh(inner));
  }
}

/** Runs the full pure-TS 3-layer Contextual Mini-Transformer forward pass. */
export function runMiniTransformer(
  rawText: string,
  model: DecodedMiniTransformer,
): MiniTransformerOutput | null {
  const tokenIds = tokenizeForMiniTransformer(rawText, model);
  const T = tokenIds.length;
  if (T <= 1) return null;

  const { embDim, dModel: D, nHeads: H, headDim: Hd, dFf, numClasses } = model;
  const attnScale = 1 / Math.sqrt(Hd);

  // 1. Dequantize looked-up embeddings [T, embDim]
  const emb = new Float32Array(T * embDim);
  for (let t = 0; t < T; t += 1) {
    const tid = tokenIds[t]!;
    const scale = model.embTableScales[tid]!;
    const srcOff = tid * embDim;
    const dstOff = t * embDim;
    for (let e = 0; e < embDim; e += 1) {
      emb[dstOff + e] = model.embTableQ[srcOff + e]! * scale;
    }
  }

  // 2. Project to dModel + positional embeddings + embLn
  const xPre = new Float32Array(T * D);
  linearTokens(emb, T, model.embProj, xPre, false);
  for (let t = 0; t < T; t += 1) {
    const off = t * D;
    for (let d = 0; d < D; d += 1) {
      xPre[off + d]! += model.posEmb[off + d]!;
    }
  }
  const x = new Float32Array(T * D);
  layerNormTokens(xPre, T, D, model.embLn, x);

  // Reusable scratch buffers across layers
  const hBuf = new Float32Array(T * D);
  const qkv = new Float32Array(T * 3 * D);
  const ctx = new Float32Array(T * D);
  const attnScores = new Float32Array(T);
  const ffMid = new Float32Array(T * dFf);

  // 3. L Pre-LayerNorm Transformer blocks
  for (let l = 0; l < model.nLayers; l += 1) {
    const blk = model.blocks[l]!;
    layerNormTokens(x, T, D, blk.ln1, hBuf);
    linearTokens(hBuf, T, blk.qkv, qkv, false);

    // Multi-head scaled dot-product self-attention
    ctx.fill(0);
    for (let h = 0; h < H; h += 1) {
      const hOff = h * Hd;
      for (let i = 0; i < T; i += 1) {
        const qBase = i * 3 * D + hOff;
        let maxS = Number.NEGATIVE_INFINITY;
        for (let j = 0; j < T; j += 1) {
          const kBase = j * 3 * D + D + hOff;
          let dot = 0;
          for (let d = 0; d < Hd; d += 1) {
            dot += qkv[qBase + d]! * qkv[kBase + d]!;
          }
          const s = dot * attnScale;
          attnScores[j] = s;
          if (s > maxS) maxS = s;
        }
        let sumExp = 0;
        for (let j = 0; j < T; j += 1) {
          const e = Math.exp(attnScores[j]! - maxS);
          attnScores[j] = e;
          sumExp += e;
        }
        const invSum = 1 / sumExp;
        const cBase = i * D + hOff;
        for (let j = 0; j < T; j += 1) {
          const w = attnScores[j]! * invSum;
          const vBase = j * 3 * D + 2 * D + hOff;
          for (let d = 0; d < Hd; d += 1) {
            ctx[cBase + d]! += w * qkv[vBase + d]!;
          }
        }
      }
    }

    linearTokens(ctx, T, blk.outProj, x, true);

    // Pre-LN Feed-Forward block
    layerNormTokens(x, T, D, blk.ln2, hBuf);
    linearTokens(hBuf, T, blk.ff1, ffMid, false);
    geluTanhInPlace(ffMid, T * dFf);
    linearTokens(ffMid, T, blk.ff2, x, true);
  }

  // 4. Final LayerNorm
  layerNormTokens(x, T, D, model.finalLn, hBuf);

  // 5. CLS + Attention Pooling -> poolProj -> L2 normalize
  let maxPool = Number.NEGATIVE_INFINITY;
  for (let t = 0; t < T; t += 1) {
    const off = t * D;
    let s = model.poolB;
    for (let d = 0; d < D; d += 1) {
      s += hBuf[off + d]! * model.poolW[d]!;
    }
    attnScores[t] = s;
    if (s > maxPool) maxPool = s;
  }
  let poolSum = 0;
  for (let t = 0; t < T; t += 1) {
    const e = Math.exp(attnScores[t]! - maxPool);
    attnScores[t] = e;
    poolSum += e;
  }
  const cat = new Float32Array(2 * D);
  for (let d = 0; d < D; d += 1) {
    cat[d] = hBuf[d]!; // CLS token
  }
  for (let t = 0; t < T; t += 1) {
    const w = attnScores[t]! / poolSum;
    const off = t * D;
    for (let d = 0; d < D; d += 1) {
      cat[D + d]! += w * hBuf[off + d]!;
    }
  }

  const pooled = new Float32Array(D);
  linearTokens(cat, 1, model.poolProj, pooled, false);
  let normSq = 0;
  for (let d = 0; d < D; d += 1) {
    normSq += pooled[d]! * pooled[d]!;
  }
  const invNorm = 1 / Math.max(Math.sqrt(normSq), 1e-6);
  for (let d = 0; d < D; d += 1) {
    pooled[d]! *= invNorm;
  }

  // 6. Classification logits + Cosine Prototype similarities
  const logits = new Float32Array(numClasses);
  linearTokens(pooled, 1, model.clsHead, logits, false);

  const protoSims = new Float32Array(numClasses);
  for (let c = 0; c < numClasses; c += 1) {
    const off = c * D;
    let dot = 0;
    for (let d = 0; d < D; d += 1) {
      dot += pooled[d]! * model.prototypes[off + d]!;
    }
    protoSims[c] = dot;
  }

  return { logits, emb: pooled, protoSims, tokenIds };
}
