import type { Visit } from '../../domain/types';
import type { LocalVisitRepository } from '../persistence/contracts';
import { sameImmutableVisit } from '../persistence/schema';

export type SyncAcknowledgment = Readonly<{ visitId: string; revision: number }>;

export interface RemoteVisitAdapter {
  upsert(visit: Visit, signal?: AbortSignal): Promise<SyncAcknowledgment>;
}

export class RemoteVisitConflict extends Error {}

/** Validate the proposed upsert. The runner commits the remote copy with the local acknowledgment. */
export function createSimulatedRemoteAdapter(repository: LocalVisitRepository): RemoteVisitAdapter {
  return {
    async upsert(visit, signal) {
      signal?.throwIfAborted();
      const snapshot = repository.getSnapshot();
      const local = snapshot?.savedVisits.find((record) => record.id === visit.id && record.revision === visit.revision);
      const remote = snapshot?.remoteVisits.find((record) => record.id === visit.id);
      if (!local || !sameImmutableVisit(local, visit)) {
        throw new RemoteVisitConflict('Invalid or conflicting simulated remote revision');
      }
      if (remote) {
        if (remote.revision === visit.revision) {
          if (!sameImmutableVisit(remote, visit)) {
            throw new RemoteVisitConflict('Conflicting simulated remote revision');
          }
          return { visitId: visit.id, revision: visit.revision };
        }
        if (remote.revision > visit.revision) {
          throw new RemoteVisitConflict('Older revision cannot overwrite newer simulated remote revision');
        }
        const activeReq = snapshot?.correctionRequests?.find(
          (req) => req.visitId === visit.id && req.status === 'resubmitted_locally'
            && req.targetRevision === remote.revision && req.replacementRevision === visit.revision,
        );
        if (!activeReq || visit.revision !== remote.revision + 1) {
          throw new RemoteVisitConflict('Replacement revision lacks an active local correction submission');
        }
        return { visitId: visit.id, revision: visit.revision };
      }
      if (visit.revision !== 1) {
        throw new RemoteVisitConflict('Unexpected unseeded revision');
      }
      return { visitId: visit.id, revision: visit.revision };
    },
  };
}
