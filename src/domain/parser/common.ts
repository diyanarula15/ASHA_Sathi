import type { ClinicalField, EvidenceSpan } from '../engineContracts';
import { normalizeTranscript, type NormalizedToken } from '../language/normalize';
import { parseNumber } from '../language/numbers';
import type { Field, FieldState, Source } from '../types';

export type Token = NormalizedToken;
export type TokenMatch = { start: number; end: number };
export type ParsedField<T> = {
  candidate: Field<T>;
  spans: EvidenceSpan[];
  consumed: Set<number>;
  reason?: string;
};

export const sentenceBreaks = new Set([',', ';', '.', '।', '!', '?', '\n']);
const conjunctions = new Set(['aur', 'और', 'and', 'but', 'lekin', 'लेकिन']);
const numericLinkers = new Set(['-', '/', 'se', 'से', 'to', 'तक']);

export function tokenText(tokens: readonly Token[], start: number, end: number): string {
  return tokens.slice(start, end).map((token) => token.text).join(' ');
}

export function phraseMatches(tokens: readonly Token[], aliases: readonly string[]): TokenMatch[] {
  const phraseIndex = getPhraseIndex(aliases);
  const matches: TokenMatch[] = [];
  for (let start = 0; start < tokens.length; start += 1) {
    const candidates = phraseIndex.get(tokens[start]!.text);
    if (!candidates) continue;
    const phrase = candidates.find((parts) => parts.every((part, offset) => tokens[start + offset]?.text === part));
    if (phrase) {
      matches.push({ start, end: start + phrase.length });
      start += phrase.length - 1;
    }
  }
  return matches;
}

type PhraseIndex = Map<string, (readonly string[])[]>;
const aliasCacheByRef = new WeakMap<readonly string[], PhraseIndex>();
const aliasCacheByKey = new Map<string, PhraseIndex>();
const MAX_ALIAS_KEY_CACHE = 64;

function getPhraseIndex(aliases: readonly string[]): PhraseIndex {
  const cachedByRef = aliasCacheByRef.get(aliases);
  if (cachedByRef) return cachedByRef;
  const key = aliases.join('\0');
  const cachedByKey = aliasCacheByKey.get(key);
  if (cachedByKey) return cachedByKey;
  const phrases = aliases
    .map((alias) => normalizeTranscript(alias).tokens.map(({ text }) => text))
    .filter((parts) => parts.length > 0)
    .sort((a, b) => b.length - a.length);
  const index: PhraseIndex = new Map();
  for (const parts of phrases) {
    const first = parts[0]!;
    const bucket = index.get(first);
    if (bucket) bucket.push(parts);
    else index.set(first, [parts]);
  }
  aliasCacheByRef.set(aliases, index);
  if (aliasCacheByKey.size >= MAX_ALIAS_KEY_CACHE) {
    const oldest = aliasCacheByKey.keys().next().value;
    if (oldest !== undefined) aliasCacheByKey.delete(oldest);
  }
  aliasCacheByKey.set(key, index);
  return index;
}

export function clauseBounds(tokens: readonly Token[], index: number, splitConjunctions = true): TokenMatch {
  const isBoundary = (token: Token | undefined) => token && (sentenceBreaks.has(token.text) || (splitConjunctions && conjunctions.has(token.text)));
  let start = index;
  let end = index;
  while (start > 0 && !isBoundary(tokens[start - 1])) start -= 1;
  while (end < tokens.length && !isBoundary(tokens[end])) end += 1;
  return { start, end };
}

export function evidenceSpan(field: ClinicalField, transcript: string, tokens: readonly Token[], range: TokenMatch): EvidenceSpan | null {
  const first = tokens[range.start];
  const last = tokens[range.end - 1];
  if (!first || !last) return null;
  return { field, start: first.start, end: last.end, text: transcript.slice(first.start, last.end) };
}

export function missing<T>(): ParsedField<T> {
  return {
    candidate: { value: null, state: 'missing', source: null, evidence: [], version: 0, confirmedVersion: null, confirmedAt: null },
    spans: [], consumed: new Set(),
  };
}

export function candidate<T>(value: T | null, state: FieldState, source: Source, spans: EvidenceSpan[], consumed: Iterable<number> = [], reason?: string): ParsedField<T> {
  return {
    candidate: { value, state, source, evidence: spans.map(({ text }) => text), version: 1, confirmedVersion: null, confirmedAt: null },
    spans, consumed: new Set(consumed), ...(reason ? { reason } : {}),
  };
}

export function indices(start: number, end: number): number[] {
  return Array.from({ length: Math.max(0, end - start) }, (_, offset) => start + offset);
}

export type NumberMatch = TokenMatch & { value: number | null; ambiguous: boolean };

/** Whole-span parsing prevents an age/dose or unknown word from becoming a BP component. */
export function numberPrefix(tokens: readonly Token[], start: number, limit: number, parse = parseNumber): NumberMatch | null {
  let result: NumberMatch | null = null;
  for (let end = start + 1; end <= Math.min(limit, start + 8); end += 1) {
    const parsed = parse(tokenText(tokens, start, end));
    if (parsed.status === 'parsed') result = { start, end, value: parsed.value, ambiguous: false };
    else if (parsed.status === 'ambiguous') result = { start, end, value: null, ambiguous: true };
  }
  if (result?.value !== null && result?.value !== undefined && numericLinkers.has(tokens[result.end]?.text ?? '')) {
    const followingStart = result.end + 1;
    let followingEnd: number | null = null;
    for (let end = followingStart + 1; end <= Math.min(limit, followingStart + 8); end += 1) {
      const following = parseNumber(tokenText(tokens, followingStart, end));
      if (following.status === 'parsed' || following.status === 'ambiguous') followingEnd = end;
    }
    // A linker only belongs to a numeric range/fraction when another number
    // immediately follows; a separate field anchor is never skipped over.
    if (followingEnd !== null) return { start, end: followingEnd, value: null, ambiguous: true };
  }
  return result;
}

export function numberSuffix(tokens: readonly Token[], start: number, end: number, parse = parseNumber): NumberMatch | null {
  for (let from = Math.max(start, end - 8); from < end; from += 1) {
    const parsed = parse(tokenText(tokens, from, end));
    if (parsed.status === 'parsed') {
      // A suffix is not an independent number when attached to an unsupported
      // range or fraction. In particular, 1/2 must never turn into two months.
      if (from > start && numericLinkers.has(tokens[from - 1]?.text ?? '')) {
        for (let left = Math.max(start, from - 9); left < from - 1; left += 1) {
          const prior = parseNumber(tokenText(tokens, left, from - 1));
          if (prior.status === 'parsed' || prior.status === 'ambiguous') {
            return { start: left, end, value: null, ambiguous: true };
          }
        }
      }
      return { start: from, end, value: parsed.value, ambiguous: false };
    }
    if (parsed.status === 'ambiguous') return { start: from, end, value: null, ambiguous: true };
  }
  return null;
}

export function isNumberToken(token: Token | undefined): boolean {
  return !!token && parseNumber(token.text).status === 'parsed';
}

const orphanCopulas = new Set(['hai', 'hain', 'है', 'हैं', 'tha', 'thi', 'the', 'था', 'थी', 'थे', 'is', 'was', 'hoon', 'हूँ']);
const orphanConjunctions = new Set(['aur', 'और', 'and', 'tatha', 'तथा', 'lekin', 'लेकिन', 'but', 'ya', 'या', 'or']);
const orphanPunctuation = new Set([',', ';', '.', '।', ':']);

/** Only understood token spans are removed; unknown in-clause words/doses remain (linear O(N) pass). */
export function residualNotes(transcript: string, tokens: readonly Token[], consumed: ReadonlySet<number>): string {
  const effective = new Set(consumed);
  const count = tokens.length;
  if (consumed.size > 0 && count > 0) {
    // Drop copulas only inside clauses that had consumed tokens and no remaining content words.
    let index = 0;
    while (index < count) {
      const text = tokens[index]!.text;
      if (sentenceBreaks.has(text) || orphanConjunctions.has(text)) {
        index += 1;
        continue;
      }
      const start = index;
      let hadConsumed = false;
      let hasContent = false;
      while (index < count) {
        const word = tokens[index]!.text;
        if (sentenceBreaks.has(word) || orphanConjunctions.has(word)) break;
        if (consumed.has(index)) hadConsumed = true;
        else if (!orphanPunctuation.has(word) && !orphanCopulas.has(word)) hasContent = true;
        index += 1;
      }
      if (hadConsumed && !hasContent) {
        for (let cursor = start; cursor < index; cursor += 1) {
          if (!effective.has(cursor) && orphanCopulas.has(tokens[cursor]!.text)) effective.add(cursor);
        }
      }
    }

    // Drop conjunctions orphaned on either side solely because adjacent tokens were consumed (O(N) precomputation).
    const leftHasContentArr = new Uint8Array(count);
    const leftHitConsumedArr = new Uint8Array(count);
    let runHasContent = false;
    let runHitConsumed = false;
    let onlyPunctOrConjSinceConsumed = false;
    for (let cursor = 0; cursor < count; cursor += 1) {
      leftHasContentArr[cursor] = runHasContent ? 1 : 0;
      leftHitConsumedArr[cursor] = runHitConsumed && onlyPunctOrConjSinceConsumed ? 1 : 0;
      const word = tokens[cursor]!.text;
      if (sentenceBreaks.has(word)) {
        runHasContent = false;
      } else if (!effective.has(cursor) && !orphanConjunctions.has(word)) {
        runHasContent = true;
      }
      if (effective.has(cursor)) {
        runHitConsumed = true;
        onlyPunctOrConjSinceConsumed = true;
      } else if (!orphanPunctuation.has(word) && !orphanConjunctions.has(word)) {
        onlyPunctOrConjSinceConsumed = false;
      }
    }

    const rightHasContentArr = new Uint8Array(count);
    const rightHitConsumedArr = new Uint8Array(count);
    runHasContent = false;
    runHitConsumed = false;
    onlyPunctOrConjSinceConsumed = false;
    for (let cursor = count - 1; cursor >= 0; cursor -= 1) {
      rightHasContentArr[cursor] = runHasContent ? 1 : 0;
      rightHitConsumedArr[cursor] = runHitConsumed && onlyPunctOrConjSinceConsumed ? 1 : 0;
      const word = tokens[cursor]!.text;
      if (sentenceBreaks.has(word)) {
        runHasContent = false;
      } else if (!effective.has(cursor) && !orphanConjunctions.has(word)) {
        runHasContent = true;
      }
      if (effective.has(cursor)) {
        runHitConsumed = true;
        onlyPunctOrConjSinceConsumed = true;
      } else if (!orphanPunctuation.has(word) && !orphanConjunctions.has(word)) {
        onlyPunctOrConjSinceConsumed = false;
      }
    }

    for (let cursor = 0; cursor < count; cursor += 1) {
      if (effective.has(cursor) || !orphanConjunctions.has(tokens[cursor]!.text)) continue;
      if ((leftHasContentArr[cursor] === 0 && leftHitConsumedArr[cursor] === 1)
        || (rightHasContentArr[cursor] === 0 && rightHitConsumedArr[cursor] === 1)) {
        effective.add(cursor);
      }
    }
  }

  let position = 0;
  const parts: string[] = [];
  tokens.forEach((token, index) => {
    if (!effective.has(index)) return;
    parts.push(transcript.slice(position, token.start));
    position = token.end;
  });
  parts.push(transcript.slice(position));
  let text = parts.join(' ').replace(/\s+/gu, ' ');
  if (effective.size > 0) {
    text = text
      .replace(/\s+([,.;।:])/gu, '$1')
      .replace(/([,;])\s*(?:[,;]+\s*)+/gu, '$1 ')
      .replace(/([.;।:])\s*[,;]+/gu, '$1')
      .replace(/[,;]\s*([.;।:])/gu, '$1');
  }
  return text.replace(/^[\s,.;।:]+|[\s,.;।:]+$/gu, '').trim();
}
