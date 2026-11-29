import type { IntentModelArtifact } from './types';

let loadedModel: IntentModelArtifact | null = null;
let inflightLoad: Promise<IntentModelArtifact | null> | null = null;

/** Returns the cached V3 NLU model if already loaded in memory, else null. */
export function getLoadedAssistantNluModel(): IntentModelArtifact | null {
  return loadedModel;
}

/** Registers an already-loaded model artifact (used by synchronous entrypoints and tests). */
export function setLoadedAssistantNluModel(artifact: IntentModelArtifact | null): void {
  loadedModel = artifact;
}

/**
 * Lazily fetches the bundled offline V3 intent model chunk on demand or during browser idle
 * so initial app startup stays lightweight while remaining 100% offline-capable once cached.
 */
export function preloadAssistantNluModel(): Promise<IntentModelArtifact | null> {
  if (loadedModel) return Promise.resolve(loadedModel);
  if (!inflightLoad) {
    inflightLoad = import('./intentModel.json')
      .then((mod) => {
        const artifact = (mod.default ?? mod) as unknown as IntentModelArtifact;
        loadedModel = artifact;
        return artifact;
      })
      .catch(() => null)
      .finally(() => {
        inflightLoad = null;
      });
  }
  return inflightLoad;
}
