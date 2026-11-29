import { systemClock, type Clock } from '../../domain/clock';
import { isUTCInstant } from '../../domain/date';
import type { CorrectionRequest, OutboxItem, Visit } from '../../domain/types';
import type { LocalVisitRepository, PersistenceErrorCode } from '../persistence/contracts';
import {
  createSimulatedRemoteAdapter, RemoteVisitConflict, type RemoteVisitAdapter, type SyncAcknowledgment,
} from './remoteAdapter';

export { createSimulatedRemoteAdapter } from './remoteAdapter';
export type { RemoteVisitAdapter, SyncAcknowledgment } from './remoteAdapter';

export type SyncErrorCode = PersistenceErrorCode
  | 'REMOTE_FAILURE' | 'REMOTE_CONFLICT' | 'REMOTE_TIMEOUT' | 'INVALID_ACKNOWLEDGMENT' | 'INVALID_SYNC_TIME';

export type SyncState = Readonly<{ running: boolean; error: SyncErrorCode | null }>;

type Options = {
  repository: LocalVisitRepository;
  remote?: RemoteVisitAdapter;
  clock?: Clock;
  isOnline?: () => boolean;
};

type Run = {
  generation: number;
  abort: AbortController;
  item: OutboxItem | null;
  promise: Promise<void>;
  unsubscribe: () => void;
};

type RemoteOutcome =
  | { kind: 'acknowledged'; acknowledgment: SyncAcknowledgment }
  | { kind: 'failed'; error: SyncErrorCode }
  | { kind: 'canceled' };

const REMOTE_TIMEOUT_MS = 10_000;
const activeRuns = new WeakMap<LocalVisitRepository, Run>();

function attemptRemote(remote: RemoteVisitAdapter, visit: Visit, signal: AbortSignal): Promise<RemoteOutcome> {
  return new Promise((resolve) => {
    const attempt = new AbortController();
    const onCancel = () => {
      finish({ kind: 'canceled' });
      attempt.abort();
    };
    const timeout = setTimeout(() => {
      finish({ kind: 'failed', error: 'REMOTE_TIMEOUT' });
      attempt.abort();
    }, REMOTE_TIMEOUT_MS);
    function finish(outcome: RemoteOutcome) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onCancel);
      resolve(outcome);
    }

    if (signal.aborted) {
      onCancel();
      return;
    }
    signal.addEventListener('abort', onCancel, { once: true });
    void Promise.resolve().then(() => {
      attempt.signal.throwIfAborted();
      return remote.upsert(visit, attempt.signal);
    }).then(
      (acknowledgment) => finish({ kind: 'acknowledged', acknowledgment }),
      (cause: unknown) => finish({
        kind: 'failed', error: cause instanceof RemoteVisitConflict ? 'REMOTE_CONFLICT' : 'REMOTE_FAILURE',
      }),
    );
  });
}

function isSameItem(left: OutboxItem, right: OutboxItem): boolean {
  return left.visitId === right.visitId && left.revision === right.revision;
}

function findVisit(visits: readonly Visit[], item: OutboxItem): Visit | undefined {
  return visits.find(({ id, revision }) => id === item.visitId && revision === item.revision);
}

function syncTimestamp(clock: Clock, visit: Visit): string | null {
  try {
    const now = clock().toISOString();
    return isUTCInstant(now) && Date.parse(now) >= Date.parse(visit.savedAt!) ? now : null;
  } catch {
    return null;
  }
}

export function createSyncRunner({
  repository,
  remote = createSimulatedRemoteAdapter(repository),
  clock = systemClock,
  isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false,
}: Options) {
  let state: SyncState = Object.freeze({ running: false, error: null });
  let online = true;
  let active: Run | null = null;
  const listeners = new Set<() => void>();

  function publish(running: boolean, error: SyncErrorCode | null) {
    if (state.running === running && state.error === error) return;
    state = Object.freeze({ running, error });
    for (const listener of listeners) {
      try { listener(); }
      catch { /* An observer cannot interrupt queue processing. */ }
    }
  }

  function canSync(): boolean {
    const snapshot = repository.getSnapshot();
    return online && isOnline() && repository.getRecoveryError() === null && snapshot !== null
      && !snapshot.settings.simulatedOffline;
  }

  function isCurrent(run: Run): boolean {
    return active === run && run.generation === repository.getGeneration();
  }

  function transition(run: Run, item: OutboxItem, from: readonly Visit['syncStatus'][], change:
    | { status: 'queued' | 'syncing'; error?: never }
    | { status: 'failed'; error: SyncErrorCode }
    | { status: 'synced'; syncedAt: string }) {
    return repository.transaction((snapshot) => {
      const visit = findVisit(snapshot.savedVisits, item);
      if (!visit || !from.includes(visit.syncStatus)) return snapshot;

      const next: Visit = change.status === 'synced'
        ? { ...visit, syncStatus: 'synced', verificationStatus: 'pending', syncedAt: change.syncedAt }
        : { ...visit, syncStatus: change.status };
      const savedVisits = snapshot.savedVisits.map((record) => record === visit ? next : record);
      if (change.status === 'synced') {
        const hasRemote = snapshot.remoteVisits.some((record) => record.id === next.id);
        const remoteVisits = hasRemote
          ? snapshot.remoteVisits.map((record) => record.id === next.id ? next : record)
          : [...snapshot.remoteVisits, next];
        const correctionRequests: CorrectionRequest[] = (snapshot.correctionRequests ?? []).map((req) =>
          req.visitId === next.id && req.status === 'resubmitted_locally' && req.replacementRevision === next.revision
            ? {
              ...req,
              deliveredToLocal: true,
              deliveredAt: req.deliveredAt ?? change.syncedAt,
              status: 'resolved_after_sync',
            }
            : req,
        );
        return {
          ...snapshot,
          savedVisits,
          remoteVisits,
          outbox: snapshot.outbox.filter((queued) => !isSameItem(queued, item)),
          correctionRequests,
        };
      }
      return {
        ...snapshot, savedVisits,
        outbox: snapshot.outbox.map((queued) => isSameItem(queued, item) ? {
          ...queued,
          attempts: queued.attempts + (change.status === 'syncing' ? 1 : 0),
          lastError: change.status === 'failed' ? change.error : null,
        } : queued),
      };
    }, run.generation);
  }

  function cancel() {
    const run = active;
    if (!run) {
      publish(false, null);
      return;
    }
    active = null;
    run.unsubscribe();
    run.abort.abort();
    const result = run.item && run.generation === repository.getGeneration()
      ? transition(run, run.item, ['syncing'], { status: 'queued' }) : null;
    activeRuns.delete(repository);
    publish(false, result && !result.ok ? result.code : null);
  }

  function continueRun(run: Run): boolean {
    if (!isCurrent(run)) return false;
    if (canSync()) return true;
    cancel();
    return false;
  }

  async function drain(run: Run) {
    let error: SyncErrorCode | null = null;
    const attempted = new Set<string>();
    const key = (item: OutboxItem) => JSON.stringify([item.visitId, item.revision]);
    try {
      if (continueRun(run) && repository.getSnapshot()?.correctionRequests?.some((req) => !req.deliveredToLocal)) {
        const delivered = repository.deliverCorrectionRequests();
        if (!delivered.ok) error = delivered.code;
      }
      while (continueRun(run)) {
        const item = repository.getSnapshot()?.outbox.find((queued) => !attempted.has(key(queued)));
        if (!item) break;
        attempted.add(key(item));
        run.item = item;

        // A failed status write can leave the previous attempt durably marked as syncing.
        const existing = findVisit(repository.getSnapshot()?.savedVisits ?? [], item);
        if (existing?.syncStatus === 'syncing') {
          const requeued = transition(run, item, ['syncing'], { status: 'queued' });
          if (!requeued.ok) { error = requeued.code; break; }
          if (!continueRun(run)) return;
        }
        const started = transition(run, item, ['queued', 'failed'], { status: 'syncing' });
        if (!started.ok) { error = started.code; break; }
        if (!continueRun(run)) return;
        const visit = findVisit(repository.getSnapshot()?.savedVisits ?? [], item);
        if (visit?.syncStatus !== 'syncing') { error = 'INVALID_SNAPSHOT'; break; }

        const outcome = await attemptRemote(remote, visit, run.abort.signal);
        if (!continueRun(run) || outcome.kind === 'canceled') return;
        let failure: SyncErrorCode | null = outcome.kind === 'failed' ? outcome.error : null;
        let commitFailed = false;
        if (outcome.kind === 'acknowledged') {
          const { acknowledgment } = outcome;
          if (acknowledgment?.visitId !== item.visitId || acknowledgment.revision !== item.revision) {
            failure = 'INVALID_ACKNOWLEDGMENT';
          } else {
            const syncedAt = syncTimestamp(clock, visit);
            if (!syncedAt) {
              failure = 'INVALID_SYNC_TIME';
            } else {
              const committed = transition(run, item, ['syncing'], { status: 'synced', syncedAt });
              if (!committed.ok) {
                failure = committed.code;
                commitFailed = true;
              }
            }
          }
        }
        if (!continueRun(run)) return;
        if (failure) {
          const failed = transition(run, item, ['syncing'], { status: 'failed', error: failure });
          error = failed.ok ? failure : failed.code;
          if (!failed.ok || commitFailed) break;
        }
        run.item = null;
      }
    } finally {
      if (active === run) {
        active = null;
        run.unsubscribe();
        activeRuns.delete(repository);
        publish(false, error);
      }
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    run(): Promise<void> {
      const existing = activeRuns.get(repository);
      if (existing) return existing.promise;
      const snap = repository.getSnapshot();
      const hasUndelivered = snap?.correctionRequests?.some((req) => !req.deliveredToLocal) ?? false;
      if (!canSync() || (!(snap?.outbox.length) && !hasUndelivered)) return Promise.resolve();

      const run: Run = {
        generation: repository.getGeneration(),
        abort: new AbortController(),
        item: null,
        promise: Promise.resolve().then(() => drain(run)),
        unsubscribe: () => {},
      };
      run.unsubscribe = repository.subscribe(() => {
        if (!isCurrent(run) || !canSync()) cancel();
      });
      active = run;
      activeRuns.set(repository, run);
      publish(true, null);
      return run.promise;
    },
    setOnline(next: boolean) {
      if (online === next) return;
      online = next;
      if (!next) cancel();
    },
    cancel,
  };
}
