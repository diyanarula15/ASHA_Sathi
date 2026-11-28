import { useSyncExternalStore } from 'react';

/** The ASHA using this phone. Demo identity only: kept on the device, never sent anywhere, no password. */
export type AshaProfile = { name: string; ashaId: string };

const STORAGE_KEY = 'asha-sathi.profile';
const listeners = new Set<() => void>();

// Declared before read() runs at module load.
export const isValidAshaId = (id: string) => /^\d{4,10}$/.test(id);

function read(): AshaProfile | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (value && typeof value === 'object' && 'name' in value && 'ashaId' in value
      && typeof value.name === 'string' && typeof value.ashaId === 'string' && isValidAshaId(value.ashaId) && value.name.trim()) {
      return { name: value.name.trim(), ashaId: value.ashaId };
    }
  } catch { /* unreadable storage means signed out */ }
  return null;
}

let profile = read();


/** Returns false when the phone refused to store it, so the screen can say so instead of losing the entry. */
export function signIn(next: AshaProfile): boolean {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { return false; }
  profile = next;
  listeners.forEach((listener) => listener());
  return true;
}

export function signOut(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* still sign out for this session */ }
  profile = null;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const get = () => profile;
export function useProfile(): AshaProfile | null { return useSyncExternalStore(subscribe, get, get); }
