import { exactKeys } from '../../common/core.mjs';
import { withMutation, MutationCleanupError, mutationCleanupDiagnostic } from '../../common/adapters.mjs';

export function cleanupDiagnostics(error) {
  const diagnostic = mutationCleanupDiagnostic(error);
  return diagnostic ? [diagnostic] : [];
}
// Consume only this group's exact callback envelope, never an arbitrary thrown payload.
export function completedMutationFailure(error, group, action, expectedResult) {
  if (!(error instanceof MutationCleanupError) || expectedResult === undefined || error.completedResult !== expectedResult) return null;
  const result = expectedResult;
  try { exactKeys(result, ['version', 'group', 'action', 'outcome', 'diagnostics', 'provenance', 'data']); }
  catch { return null; }
  if (result.version !== '1.0.0' || result.group !== group || result.action !== action || !Array.isArray(result.diagnostics) || !Array.isArray(result.provenance) || !['success', 'mismatch', 'unavailable', 'denied'].includes(result.outcome)) return null;
  return { ...result, outcome: 'denied', diagnostics: [...result.diagnostics, ...cleanupDiagnostics(error)] };
}
export async function withMutationResult({ group, action, publish, ...guard }) {
  let completedResult;
  try { return await withMutation({ ...guard, publish: async context => { completedResult = await publish(context); return completedResult; } }); }
  catch (error) { const completed = completedMutationFailure(error, group, action, completedResult); if (completed) return completed; throw error; }
}
