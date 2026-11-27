import type { Visit } from '../../domain/types';
import type { PersistedSnapshot } from './contracts';

/** Phase 6 reads these committed records; drafts never enter saved or claim inputs. */
export const selectSavedVisits = (snapshot: PersistedSnapshot): readonly Visit[] => snapshot.savedVisits;
export const selectQueuedVisits = (snapshot: PersistedSnapshot): readonly Visit[] =>
  snapshot.savedVisits.filter((visit) => visit.syncStatus === 'queued' || visit.syncStatus === 'syncing');
export const selectFailedVisits = (snapshot: PersistedSnapshot): readonly Visit[] =>
  snapshot.savedVisits.filter((visit) => visit.syncStatus === 'failed');
export const selectRemoteVisits = (snapshot: PersistedSnapshot): readonly Visit[] => snapshot.remoteVisits;
export const selectPendingReviewVisits = (snapshot: PersistedSnapshot): readonly Visit[] =>
  snapshot.remoteVisits.filter((visit) => visit.syncStatus === 'synced' && visit.verificationStatus === 'pending');
export const selectClaimInputs = selectSavedVisits;
