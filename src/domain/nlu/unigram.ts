/**
 * Zero-dependency SentencePiece Unigram LM Viterbi tokenizer and compact binary decoder.
 * Runs identically in browser and Node.js with zero external dependencies.
 */

export type UnigramTokenizer = Readonly<{
  vocabMap: ReadonlyMap<string, { id: number; score: number }>;
  maxPieceLen: number;
}>;

const SPACE_MARK = '\u2581';
const UNK_PENALTY = -22.0;

/** Decodes a base64 string into a Uint8Array in both browser and Node environments. */
export function decodeBase64ToBytes(b64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const buf = (globalThis as unknown as { Buffer: { from: (s: string, enc: string) => Uint8Array } }).Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Reads little-endian Int16Array from a Uint8Array safely regardless of byte offset. */
export function bytesToInt16Array(bytes: Uint8Array): Int16Array {
  const count = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getInt16(i * 2, true);
  }
  return out;
}

/** Reads little-endian Uint16Array from a Uint8Array safely regardless of byte offset. */
export function bytesToUint16Array(bytes: Uint8Array): Uint16Array {
  const count = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  const out = new Uint16Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getUint16(i * 2, true);
  }
  return out;
}

/** Reads little-endian Float32Array from a Uint8Array safely regardless of byte offset. */
export function bytesToFloat32Array(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

export function buildUnigramTokenizer(
  pieces: readonly string[],
  scores: Int16Array,
  maxPieceLen: number,
): UnigramTokenizer {
  const vocabMap = new Map<string, { id: number; score: number }>();
  for (let i = 0; i < pieces.length; i += 1) {
    vocabMap.set(pieces[i]!, { id: i, score: scores[i]! / 100 });
  }
  return { vocabMap, maxPieceLen: Math.max(1, maxPieceLen) };
}

/**
 * Exact Viterbi segmentation for SentencePiece Unigram LM (`▁`-prefixed words).
 * Unknown single characters are skipped cleanly rather than emitting noisy UNK vectors.
 */
export function tokenizeUnigram(text: string, tokenizer: UnigramTokenizer): number[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const surface = `${SPACE_MARK}${trimmed.replace(/\s+/g, SPACE_MARK)}`;
  const n = surface.length;
  const bestScore = new Float64Array(n + 1);
  bestScore.fill(Number.NEGATIVE_INFINITY);
  bestScore[0] = 0;
  const prevPos = new Int32Array(n + 1);
  const bestId = new Int32Array(n + 1);
  bestId.fill(-1);

  const { vocabMap, maxPieceLen } = tokenizer;

  for (let i = 0; i < n; i += 1) {
    const cur = bestScore[i]!;
    if (cur === Number.NEGATIVE_INFINITY) continue;
    const limit = Math.min(n, i + maxPieceLen);
    let matchedAny = false;
    for (let end = i + 1; end <= limit; end += 1) {
      const entry = vocabMap.get(surface.slice(i, end));
      if (!entry) continue;
      matchedAny = true;
      const cand = cur + entry.score;
      if (cand > bestScore[end]!) {
        bestScore[end] = cand;
        prevPos[end] = i;
        bestId[end] = entry.id;
      }
    }
    if (!matchedAny) {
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
    const id = bestId[pos]!;
    if (id >= 0) ids.push(id);
    pos = prevPos[pos]!;
  }
  ids.reverse();
  return ids;
}
