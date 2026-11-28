import { useSyncExternalStore } from 'react';

export type Lang = 'hi' | 'en';

const STORAGE_KEY = 'asha-sathi.lang';
const listeners = new Set<() => void>();
// Each copy object keeps its Hindi original so we can swap languages in place and back again.
const packs: Array<{ target: Record<string, unknown>; hindi: Record<string, unknown>; english: Record<string, unknown> }> = [];

function readStored(): Lang {
  try { return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'hi'; } catch { return 'hi'; }
}

let lang: Lang = readStored();

/**
 * Registers the English values for a copy object. The object is mutated in place on language change,
 * so every existing `import { copy }` keeps working; read copy at render time, never at module scope.
 */
export function registerCopy<T extends object>(target: T, english: { [K in keyof T]: unknown }): void {
  const record = target as Record<string, unknown>;
  packs.push({ target: record, hindi: { ...record }, english: english as Record<string, unknown> });
  if (lang === 'en') Object.assign(record, english);
}

/** The Hindi original of a registered copy object. Spoken prompts stay Hindi whatever the interface language. */
export function hindiOf<T extends object>(target: T): T {
  return (packs.find((pack) => pack.target === target)?.hindi ?? target) as T;
}

export function getLang(): Lang { return lang; }

export function setLang(next: Lang): void {
  if (next === lang) return;
  lang = next;
  for (const pack of packs) Object.assign(pack.target, next === 'en' ? pack.english : pack.hindi);
  document.documentElement.lang = next;
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* preference only; the switch still works this session */ }
  listeners.forEach((listener) => listener());
}

/** BCP-47 locale for Intl formatting in the current interface language. */
export function intlLocale(): string { return lang === 'en' ? 'en-IN' : 'hi-IN'; }

function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useLang(): Lang { return useSyncExternalStore(subscribe, getLang, getLang); }

if (typeof document !== 'undefined') document.documentElement.lang = lang;
