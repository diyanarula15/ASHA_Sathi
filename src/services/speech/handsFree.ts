import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'asha_sathi_hands_free_v1';

/** Delay after opening Assistant before auto-listening so the sheet glide completes cleanly. */
export const ASSISTANT_AUTO_LISTEN_MS = 260;
/** Silence buffer after Assistant clarification TTS ends before auto-re-listening once. */
export const ASSISTANT_CLARIFICATION_RELISTEN_MS = 450;
/** Visual verification countdown before auto-opening Capture for a verified patient. */
export const ASSISTANT_HANDOFF_MS = 1400;
/** Maximum wait for Assistant TTS readback before proceeding with verified handoff. */
export const ASSISTANT_HANDOFF_TTS_MAX_MS = 3200;
/** Echo-tail buffer after landing on Capture before auto-arming the clinical-note mic. */
export const CAPTURE_AUTO_ARM_MS = 650;
/** Echo-tail buffer after Confirmation read-back TTS ends before auto-arming the yes/no mic. */
export const CONFIRMATION_AUTO_ARM_MS = 550;

let cachedEnabled: boolean | null = null;
const listeners = new Set<() => void>();

function readStored(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
    return true;
  } catch {
    return true;
  }
}

export function isHandsFreeVoiceEnabled(): boolean {
  if (cachedEnabled === null) cachedEnabled = readStored();
  return cachedEnabled;
}

export function setHandsFreeVoiceEnabled(enabled: boolean): void {
  cachedEnabled = enabled;
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    /* Private browsing / quota errors keep in-memory preference only. */
  }
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== 'undefined') {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        cachedEnabled = readStored();
        listener();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useHandsFreeVoice(): boolean {
  return useSyncExternalStore(subscribe, isHandsFreeVoiceEnabled, () => true);
}
