import type { CorrectionRequest, FollowUpCompletion, RevisionLink, Visit } from '../../domain/types';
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

export const selectRevisionHistory = (snapshot: PersistedSnapshot, visitId?: string): readonly Visit[] => {
  const history = snapshot.revisionHistory ?? [];
  return visitId ? history.filter((visit) => visit.id === visitId) : history;
};

export const selectRevisionLinks = (snapshot: PersistedSnapshot, visitId?: string): readonly RevisionLink[] => {
  const links = snapshot.revisionLinks ?? [];
  return visitId ? links.filter((link) => link.visitId === visitId) : links;
};

export const selectCorrectionRequests = (snapshot: PersistedSnapshot): readonly CorrectionRequest[] =>
  snapshot.correctionRequests ?? [];

export const selectDeliveredOpenCorrections = (snapshot: PersistedSnapshot): readonly CorrectionRequest[] =>
  (snapshot.correctionRequests ?? []).filter(
    (req) => req.deliveredToLocal && req.status === 'requested',
  );

export const selectFollowUpCompletions = (snapshot: PersistedSnapshot): readonly FollowUpCompletion[] =>
  snapshot.followUpCompletions ?? [];
