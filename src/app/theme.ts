import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'asha-sathi.theme';
const listeners = new Set<() => void>();
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

function initial(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch { /* fall through to the system setting */ }
  return media?.matches ? 'dark' : 'light';
}

let theme: Theme = initial();

function apply() {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#161513' : '#F7EFDA');
}

export function getTheme(): Theme { return theme; }

export function setTheme(next: Theme): void {
  if (next === theme) return;
  theme = next;
  apply();
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* preference only */ }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useTheme(): Theme { return useSyncExternalStore(subscribe, getTheme, getTheme); }

if (typeof document !== 'undefined') apply();
