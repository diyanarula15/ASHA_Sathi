import type { LiveRecognizer, RecordingSnapshot } from './contracts';
import { createBrowserRecognizer } from './recognition';
import { createLocalRecognizer } from './localRecognizer';
import { getLocalSpeechStatus, localCaptureSupported } from './localStatus';

const SAFE_LOCAL_CONTEXTS: ReadonlySet<string> = new Set([
  'visit_summary', 'confirmation', 'assistant', 'bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven',
]);

/** Select once per user-initiated recording. Never reopen the mic to retry a failed upload. */
export function createPreferredRecognizer(): LiveRecognizer {
  const browser = createBrowserRecognizer();
  const local = createLocalRecognizer();
  let active: { engine: LiveRecognizer } | null = null;
  function begin(
    options: Parameters<LiveRecognizer['start']>[0], update: Parameters<LiveRecognizer['start']>[1],
    stream?: { getTracks(): Array<{ stop(): void }> },
  ): boolean {
    if (active) { stream?.getTracks().forEach((track) => track.stop()); return false; }
    const useLocal = !!stream && localCaptureSupported() && getLocalSpeechStatus().state === 'ready';
    const engine = useLocal ? local : browser;
    const session = { engine };
    active = session;
    const deliver = (snapshot: RecordingSnapshot) => {
      if (active !== session) return;
      if (['completed', 'error', 'cancelled'].includes(snapshot.status)) active = null;
      update({ ...snapshot, provider: useLocal ? 'local' : 'browser' });
    };
    let started: boolean;
    if (useLocal && stream) {
      const localContext = options.context && SAFE_LOCAL_CONTEXTS.has(options.context) ? options.context : undefined;
      started = local.startWithStream!(
        { recordingId: options.recordingId, isOnline: options.isOnline, ...(localContext ? { context: localContext } : {}) },
        deliver,
        stream,
      );
    } else {
      stream?.getTracks().forEach((track) => track.stop());
      started = browser.start(options, deliver);
    }
    if (!started && active === session) active = null;
    return started;
  }
  return {
    start: (options, update) => begin(options, update),
    startWithStream: (options, update, stream) => begin(options, update, stream),
    stop: () => active?.engine.stop(),
    cancel: () => { const session = active; session?.engine.cancel(); if (active === session) active = null; },
    isActive: () => active !== null,
  };
}
