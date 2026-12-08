import { KitError } from '../../common/core.mjs';
import { withMutation, MutationCleanupError, mutationCleanupDiagnostic } from '../../common/adapters.mjs';

// One scope per action, shared with that action's nested schema-cache writers.
// No provider receives this scope. Never consume an error's claimed payload:
// only the exact value from an actually completed local callback is retained.
export function createMutationScope() {
  let retained = null;
  return Object.freeze({
    async run({ publish, ...guard }) {
      retained = null;
      let completed = false, localResult;
      try {
        const result = await withMutation({ ...guard, publish: async context => {
          localResult = await publish(context);
          completed = true;
          return localResult;
        } });
        retained = null;
        return result;
      } catch (error) {
        if (error instanceof MutationCleanupError && completed && localResult !== undefined && error.completedResult === localResult) retained = { error, value: localResult };
        // A nested cache guard may already have retained this same error/result.
        // An incomplete outer document callback must not promote it to a document
        // receipt or erase the actual completed cache persistence facts.
        throw error;
      }
    },
    completed(error) { return retained !== null && retained.error === error ? retained.value : null; },
    diagnostics(error) {
      const cleanup = mutationCleanupDiagnostic(error);
      if (error instanceof MutationCleanupError) {
        return retained !== null && retained.error === error ? [cleanup] : [{ code: 'coordination-release-failed', message: 'Cleanup result is not bound to a completed local callback; publication and persistence facts withheld' }];
      }
      return [{ code: error instanceof KitError ? error.code : 'execution-failed', message: error instanceof KitError ? error.message : 'Operation failed; raw error withheld' }, ...(cleanup ? [cleanup] : [])];
    }
  });
}
export function completedMutationData(scope, error) {
  const value = scope.completed(error);
  return value?.kind === 'schema-cache-persistence' ? { cachePersistence: value } : value;
}
