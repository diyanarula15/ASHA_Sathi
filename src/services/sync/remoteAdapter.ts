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
      const matches = (record: Visit) => record.id === visit.id && record.revision === visit.revision;
      const local = snapshot?.savedVisits.find(matches);
      const remote = snapshot?.remoteVisits.find(matches);
      if (!local || !sameImmutableVisit(local, visit) || (remote && !sameImmutableVisit(remote, visit))) {
        throw new RemoteVisitConflict('Invalid or conflicting simulated remote revision');
      }
      return { visitId: visit.id, revision: visit.revision };
    },
  };
}
