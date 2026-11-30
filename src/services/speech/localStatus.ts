export type LocalSpeechStatus = { state: 'unavailable' | 'loading' | 'ready'; model: string };
let status: LocalSpeechStatus = { state: 'unavailable', model: '' };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;
let recheckRequested = false;
let unavailableAttempts = 0;

const UNAVAILABLE_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000] as const;

export function getLocalSpeechStatus(): LocalSpeechStatus { return status; }
export function localCaptureSupported(): boolean {
  return typeof MediaRecorder === 'function' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

function scheduleNext(): void {
  clearTimeout(timer);
  timer = undefined;
  if (!listeners.size || !localCaptureSupported()) return;
  let delay: number;
  if (status.state === 'loading') {
    delay = 3_000;
  } else if (status.state === 'ready') {
    delay = 15_000;
  } else {
    const index = Math.min(unavailableAttempts, UNAVAILABLE_BACKOFF_MS.length - 1);
    delay = UNAVAILABLE_BACKOFF_MS[index]!;
    unavailableAttempts += 1;
  }
  timer = setTimeout(() => {
    timer = undefined;
    void checkLocalSpeech();
  }, delay);
}

/** Health discovery sends no audio and requires no recording consent. */
export async function checkLocalSpeech(): Promise<void> {
  if (!localCaptureSupported()) return;
  if (checking) {
    recheckRequested = true;
    return;
  }
  checking = true;
  clearTimeout(timer);
  timer = undefined;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 8_000);
  try {
    const response = await fetch('/api/speech/status', { signal: abort.signal, cache: 'no-store' });
    if (!response.ok) throw new Error('unavailable');
    const data = await response.json() as { available?: boolean; state?: string; model?: string };
    const next: LocalSpeechStatus = {
      state: data.available === true ? 'ready' : data.state === 'loading' ? 'loading' : 'unavailable',
      model: typeof data.model === 'string' && /^[a-z0-9-]{1,30}$/.test(data.model) ? data.model : '',
    };
    if (next.state !== 'unavailable') unavailableAttempts = 0;
    if (next.state !== status.state || next.model !== status.model) status = next;
  } catch {
    if (status.state !== 'unavailable' || status.model !== '') status = { state: 'unavailable', model: '' };
  } finally {
    clearTimeout(timeout);
    checking = false;
    listeners.forEach((listener) => listener());
    if (recheckRequested) {
      recheckRequested = false;
      void checkLocalSpeech();
    } else {
      scheduleNext();
    }
  }
}

export function refreshLocalSpeech(): void {
  unavailableAttempts = 0;
  clearTimeout(timer);
  timer = undefined;
  void checkLocalSpeech();
}

const onOnline = () => {
  refreshLocalSpeech();
};

export function subscribeLocalSpeech(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
    if (localCaptureSupported()) refreshLocalSpeech();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearTimeout(timer);
      timer = undefined;
      recheckRequested = false;
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
    }
  };
}
