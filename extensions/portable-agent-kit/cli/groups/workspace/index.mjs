import * as fs from 'node:fs/promises';
import path from 'node:path';
import { envelope, KitError, fail, canonicalPath, confinedPath, readSnapshot, canonicalJSON, sha256, assertWritePath } from '../../common/core.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { createManifest } from '../../common/manifests.mjs';
import { taskInput, workspaceInput, workspaceFindings, workspaceFacts, artifact, assertIsolated } from './contracts.mjs';
import { repository, committedFile, ensureEmpty, proof } from './git.mjs';
import { createValidationCache, VALIDATION_CACHE } from './cache.mjs';
import { withMutationResult, cleanupDiagnostics } from './mutation-result.mjs';
export const apiVersion = '1.0.0';
async function create(options, adapters) {
  const task = await taskInput(options.task, options); const input = await workspaceInput(options.manifest, options); const m = input.value;
  const repo = await repository(options['source-root']); const root = await canonicalPath(options['output-root']);
  assertIsolated(root, [repo.root, task.path, input.path, ...m.data.dependencies.map(d => path.resolve(d.sourcePath))]); await ensureEmpty(root);
  if (repo.head !== task.value.base || m.data.base !== task.value.base || m.data.repo !== repo.root || canonicalJSON([...m.artifacts.map(a=>a.path)].sort()) !== canonicalJSON([...task.value.paths].sort())) fail('mutation-denied', 'Workspace task/base/allowlist mismatch');
  const files = []; for (const a of m.artifacts) { const f = await committedFile(repo.root, task.value.base, a.path, options['max-input-bytes']); if (['blob','mode','sha256','length'].some(k=>a[k] !== f[k])) fail('mutation-denied', 'Committed workspace input mismatch'); files.push(f); }
  const dependencies = []; for (const d of m.data.dependencies) { const s = await readSnapshot(d.sourcePath, { maxBytes: options['max-input-bytes'] ?? 16777216, rejectHardlinks: true }); if (s.sha256 !== d.sha256 || s.length !== d.length || ((s.mode & 0o111) ? '100755' : '100644') !== d.mode) fail('unavailable-dependency', 'Required dependency projection unavailable'); dependencies.push({ ...d, bytes: s.bytes }); }
  const result = createManifest('workspace', { sources: m.sources, artifacts: files.map(f=>artifact(f,`${task.value.base}:${f.path}`)), axes: m.axes, data: { ...m.data, root, taskHash: task.sha256 } });
  const request = { version: apiVersion, operationId: task.value.operationId, operation: 'workspace.create', paths: [root], base: task.value.base, inputHashes: [task.sha256,input.sha256], purpose: 'publication' };
  const completed = await withMutationResult({ group: 'workspace', action: 'create', options, adapters, request, protectedPaths: [repo.root,task.path,input.path], freshCheck: async()=>{ await ensureEmpty(root); if ((await repository(repo.root)).head !== task.value.base || (await taskInput(task.path,options)).sha256 !== task.sha256 || (await workspaceInput(input.path,options)).sha256 !== input.sha256) fail('mutation-denied','Workspace inputs changed'); for (const d of dependencies) if ((await readSnapshot(d.sourcePath, {rejectHardlinks:true})).sha256 !== d.sha256) fail('mutation-denied','Dependency changed'); }, publish: async({assertHeld})=>{
    for (const f of [...files,...dependencies]) { await assertHeld(); const target = await confinedPath(root,f.path,{allowMissing:true}); await assertWritePath(target); await fs.mkdir(path.dirname(target),{recursive:true}); await assertWritePath(target); await fs.writeFile(target,f.bytes,{flag:'wx',mode:f.mode==='100755'?0o755:0o644}); await fs.chmod(target,f.mode==='100755'?0o755:0o644); }
    await assertHeld(); const target=await assertWritePath(path.join(root,'manifest.json')); await fs.writeFile(target,canonicalJSON(result)+'\n',{flag:'wx',mode:0o600});
    const checked=await workspaceFindings({path:target,sha256:sha256(canonicalJSON(result)+'\n'),length:Buffer.byteLength(canonicalJSON(result)+'\n'),value:result}); if(checked.diagnostics.length) fail('recovery-required','Workspace final readback failed'); await assertHeld();
    return envelope('workspace','create',{provenance:[proof(task),proof(input)],data:{manifest:result,path:path.join(root,'manifest.json')}});
  } });
  return completed;
}
export async function execute({ action, options, context }) {
  try {
    if(context?.apiVersion!==apiVersion) fail('group-contract','Unsupported API version'); const adapters=context.adapters??emptyAdapters;
    if(options['cache-root']&&!options[VALIDATION_CACHE]) { const cache=await createValidationCache({group:'workspace',action,options,adapters}); return await cache.run(()=>execute({action,options:Object.freeze({...options,[VALIDATION_CACHE]:cache}),context})); }
    if(action==='create') return await create(options,adapters);
    if(action==='verify') { const m=await workspaceInput(options.manifest,options); const result=await workspaceFindings(m,options['source-root']); return envelope('workspace',action,{outcome:result.diagnostics.length?'mismatch':'success',diagnostics:result.diagnostics,provenance:result.provenance,data:{valid:!result.diagnostics.length,axes:m.value.axes}}); }
    if(action==='diff') { const left=await workspaceInput(options.left,options); const right=await workspaceInput(options.right,options); const a=await workspaceFindings(left); const b=await workspaceFindings(right); const diagnostics=[...a.diagnostics,...b.diagnostics]; const differences=[]; const l=workspaceFacts(left.value); const r=workspaceFacts(right.value); for(const key of Object.keys(l)) if(canonicalJSON(l[key])!==canonicalJSON(r[key])) differences.push({field:key,left:l[key],right:r[key]}); return envelope('workspace',action,{outcome:diagnostics.length||differences.length?'mismatch':'success',diagnostics,provenance:[...a.provenance,...b.provenance],data:{differences}}); }
    fail('invalid-usage','Unknown workspace action');
  } catch(e) { const cleanup=cleanupDiagnostics(e); return envelope('workspace',action,{outcome:cleanup.length?'denied':e instanceof KitError&&e.exitCode===1?'mismatch':e instanceof KitError&&['mutation-denied','recovery-required'].includes(e.code)?'denied':'unavailable',diagnostics:[{code:e instanceof KitError?e.code:'execution-failed',message:e instanceof KitError?e.message:'Operation failed; raw diagnostics withheld'},...cleanup]}); }
}
