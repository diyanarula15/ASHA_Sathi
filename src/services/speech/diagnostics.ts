/** Bounded, in-memory speech lifecycle diagnostics. Never record transcript or audio data. */
export type SpeechDiagnosticDetails = {
  run?: number;
  code?: string;
  exceptionName?: string;
  status?: string;
};

export type SpeechDiagnosticEntry = {
  event: string;
  timestamp: string;
  elapsedMs: number;
  run?: number;
  code?: string;
  exceptionName?: string;
  status?: string;
};

export type SpeechDiagnostics = {
  record(event: string, details?: SpeechDiagnosticDetails): void;
  getEvents(): SpeechDiagnosticEntry[];
  clear(): void;
};

export type SpeechDiagnosticsOptions = {
  enabled: boolean;
  now?: () => number;
  write?: (entry: SpeechDiagnosticEntry) => void;
};

const MAX_EVENTS = 100;
const ALLOWED_EVENTS = new Set([
  'start-called', 'start-returned', 'start-threw', 'onstart', 'onaudiostart',
  'onaudioend', 'onsoundstart', 'onsoundend', 'onspeechstart', 'onspeechend',
  'onresult', 'onerror', 'onend', 'connection-timeout', 'no-speech-timeout',
  'max-duration', 'stop-called', 'stop-returned', 'stop-threw', 'stop-timeout',
  'cancel-called', 'cancelled', 'capability-check', 'permission-state',
]);
const ALLOWED_STATUSES = new Set([
  'granted', 'denied', 'prompt', 'unsupported', 'online', 'offline', 'secure',
  'insecure', 'connected', 'connecting', 'listening', 'stopping', 'error',
  'cancelled', 'ended', 'ready', 'unavailable',
]);
const ALLOWED_EXCEPTION_NAMES = new Set([
  'AbortError', 'NotAllowedError', 'NotFoundError', 'NotReadableError',
  'SecurityError', 'InvalidStateError', 'NetworkError', 'TypeError', 'Error',
]);
const SAFE_CODE = /^[a-z0-9_-]{1,80}$/i;

function optionalNumber(value: number | undefined): number | undefined {
  return Number.isSafeInteger(value) && value! >= 0 ? value : undefined;
}

export function createSpeechDiagnostics(options: SpeechDiagnosticsOptions): SpeechDiagnostics {
  const now = options.now ?? (() => globalThis.performance?.now?.() ?? Date.now());
  const origin = now();
  const entries: SpeechDiagnosticEntry[] = [];

  return {
    record(event, details = {}) {
      if (!options.enabled || !ALLOWED_EVENTS.has(event)) return;
      const elapsedMs = Math.max(0, Math.round(now() - origin));
      const entry: SpeechDiagnosticEntry = {
        event,
        timestamp: new Date().toISOString(),
        elapsedMs,
      };
      const run = optionalNumber(details.run);
      if (run !== undefined) entry.run = run;
      if (details.code && SAFE_CODE.test(details.code)) entry.code = details.code;
      if (details.exceptionName && ALLOWED_EXCEPTION_NAMES.has(details.exceptionName)) {
        entry.exceptionName = details.exceptionName;
      }
      if (details.status && ALLOWED_STATUSES.has(details.status)) entry.status = details.status;
      entries.push(entry);
      if (entries.length > MAX_EVENTS) entries.shift();
      options.write?.({ ...entry });
    },
    getEvents: () => entries.map((entry) => ({ ...entry })),
    clear: () => { entries.length = 0; },
  };
}

declare global {
  interface Window {
    __ASHA_SPEECH_DIAGNOSTICS__?: Pick<SpeechDiagnostics, 'getEvents' | 'clear'>;
  }
}

const development = import.meta.env.DEV;
const diagnostics = createSpeechDiagnostics({
  enabled: development,
  write: development ? (entry) => console.debug('[speech]', entry) : undefined,
});

if (development && typeof window !== 'undefined') {
  window.__ASHA_SPEECH_DIAGNOSTICS__ = {
    getEvents: diagnostics.getEvents,
    clear: diagnostics.clear,
  };
}

/** Record lifecycle metadata only; arbitrary event names and unapproved field values are dropped. */
export function recordSpeechDiagnostic(event: string, details?: SpeechDiagnosticDetails): void {
  diagnostics.record(event, details);
}
