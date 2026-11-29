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

/** Only understood token spans are removed; unknown in-clause words/doses remain. */
export function residualNotes(transcript: string, tokens: readonly Token[], consumed: ReadonlySet<number>): string {
  const effective = new Set(consumed);
  if (consumed.size > 0) {
    // Drop copulas only inside clauses that had consumed tokens and no remaining content words.
    for (let index = 0; index < tokens.length; index += 1) {
      if (effective.has(index) || !orphanCopulas.has(tokens[index]!.text)) continue;
      let start = index;
      while (start > 0 && !sentenceBreaks.has(tokens[start - 1]!.text) && !orphanConjunctions.has(tokens[start - 1]!.text)) start -= 1;
      let end = index + 1;
      while (end < tokens.length && !sentenceBreaks.has(tokens[end]!.text) && !orphanConjunctions.has(tokens[end]!.text)) end += 1;
      let hadConsumed = false;
      let hasContent = false;
      for (let cursor = start; cursor < end; cursor += 1) {
        if (consumed.has(cursor)) { hadConsumed = true; continue; }
        const word = tokens[cursor]!.text;
        if (!orphanPunctuation.has(word) && !orphanCopulas.has(word) && !orphanConjunctions.has(word)) {
          hasContent = true;
          break;
        }
      }
      if (hadConsumed && !hasContent) effective.add(index);
    }

    // Drop conjunctions orphaned on either side solely because adjacent tokens were consumed.
    for (let index = 0; index < tokens.length; index += 1) {
      if (effective.has(index) || !orphanConjunctions.has(tokens[index]!.text)) continue;
      let leftHasContent = false;
      for (let cursor = index - 1; cursor >= 0 && !sentenceBreaks.has(tokens[cursor]!.text); cursor -= 1) {
        if (!effective.has(cursor) && !orphanConjunctions.has(tokens[cursor]!.text)) { leftHasContent = true; break; }
      }
      let leftHitConsumed = false;
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        if (effective.has(cursor)) { leftHitConsumed = true; break; }
        const word = tokens[cursor]!.text;
        if (!orphanPunctuation.has(word) && !orphanConjunctions.has(word)) break;
      }
      let rightHasContent = false;
      for (let cursor = index + 1; cursor < tokens.length && !sentenceBreaks.has(tokens[cursor]!.text); cursor += 1) {
        if (!effective.has(cursor) && !orphanConjunctions.has(tokens[cursor]!.text)) { rightHasContent = true; break; }
      }
      let rightHitConsumed = false;
      for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
        if (effective.has(cursor)) { rightHitConsumed = true; break; }
        const word = tokens[cursor]!.text;
        if (!orphanPunctuation.has(word) && !orphanConjunctions.has(word)) break;
      }
      if ((!leftHasContent && leftHitConsumed) || (!rightHasContent && rightHitConsumed)) {
        effective.add(index);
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
