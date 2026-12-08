import * as fs from 'node:fs/promises';
import path from 'node:path';
import { envelope, fail, KitError, canonicalJSON, canonicalPath, assertWritePath, confinedPath, readSnapshot } from '../../common/core.mjs';
import { emptyAdapters } from '../../common/adapters.mjs';
import { createManifest } from '../../common/manifests.mjs';
import { assertIsolated, taskInput } from '../workspace/contracts.mjs';
import { ensureEmpty, repository, preservation, proof, gitText, committedFile } from '../workspace/git.mjs';
import { preflight, preparedManifest, preparedInput, preparedCheck, candidateInput } from './contracts.mjs';
import { createTree, validatePolicy, commitObject, actualCAS, reconcile, inspectCommit } from './git.mjs';
import { createValidationCache, VALIDATION_CACHE } from '../workspace/cache.mjs';
import { withMutationResult, cleanupDiagnostics } from '../workspace/mutation-result.mjs';
export const apiVersion='1.0.0';
async function durableFile(target,bytes,mode=0o600) { await assertWritePath(target); await fs.mkdir(path.dirname(target),{recursive:true}); await assertWritePath(target); const h=await fs.open(target,'wx',mode); try{await h.writeFile(bytes);await h.chmod(mode);await h.sync();}finally{await h.close();} }
async function prepare(options,adapters) {
  const check=await preflight(options); const root=await canonicalPath(options['output-root']); assertIsolated(root,[check.repo.root,check.task.path,check.candidate.path]); await ensureEmpty(root);
  const request={version:apiVersion,operationId:check.task.value.operationId,operation:'delivery.prepare',paths:[root],base:check.repo.head,inputHashes:[check.task.sha256,check.candidate.sha256],purpose:'persistence'}; let m;
  const completed=await withMutationResult({group:'delivery',action:'prepare',options,adapters,request,protectedPaths:[check.repo.root,check.task.path,check.candidate.path],freshCheck:async()=>{await ensureEmpty(root); const fresh=await preflight(options); if(fresh.task.sha256!==check.task.sha256||fresh.candidate.sha256!==check.candidate.sha256||fresh.preserved.sha256!==check.preserved.sha256) fail('mutation-denied','Delivery preflight changed');},publish:async({assertHeld})=>{
    await assertHeld(); await durableFile(await confinedPath(root,'task.json',{allowMissing:true}),check.task.bytes); await assertHeld(); await durableFile(await confinedPath(root,'candidate.json',{allowMissing:true}),check.candidate.bytes);
    for(const f of check.files) {await assertHeld();await durableFile(await confinedPath(root,`content/${f.path}`,{allowMissing:true}),f.bytes,f.mode==='100755'?0o755:0o644);}
    await assertHeld(); const tree=await createTree(check,root); m=preparedManifest(check,root,tree);
    await assertHeld(); const target=await confinedPath(root,'prepared.json',{allowMissing:true}); await durableFile(target,canonicalJSON(m)+'\n'); const snapshot=await preparedInput(target,options); await preparedCheck(snapshot,options); await assertHeld();
    return envelope('delivery','prepare',{provenance:check.provenance,data:{manifest:m,path:path.join(root,'prepared.json')}});
  }}); return completed;
}
async function commit(options,adapters) {
  const snapshot=await preparedInput(options.manifest,options); const m=snapshot.value; const check=await preparedCheck(snapshot,options); const root=await canonicalPath(m.data.root); assertIsolated(root,[check.repo.root]);
  if(!check.repo.ref) fail('mutation-denied','Detached HEAD publication unsupported'); const provider=adapters.require('gitPublication');
  const request={version:apiVersion,operationId:m.data.operationId,operation:'delivery.commit',paths:[check.repo.root,root],base:m.data.base,inputHashes:[snapshot.sha256,m.data.taskHash,m.data.candidateHash],purpose:'publication'};
  let result;
  const completed=await withMutationResult({group:'delivery',action:'commit',options,adapters,request,freshCheck:async()=>{if((await preparedInput(snapshot.path,options)).sha256!==snapshot.sha256) fail('mutation-denied','Prepared manifest changed'); await preparedCheck(snapshot,options);},publish:async({lease,assertHeld})=>{
    await assertHeld(); const policy=validatePolicy(await provider.validatePolicy({repo:check.repo.root,request}),m.data.ref);
    // Complete candidate/tree/request validation and explicit policy precede any ref publication.
    const object=await commitObject(m,check,options.message,policy); let calls=0; let publicationProof; let failed=false; const diagnostics=[]; let open=true; let pending;
    const publish=()=>{calls++;if(!open||calls!==1){const refused=Promise.reject(new KitError('mutation-denied','CAS callback is single-use and bounded by provider return'));refused.catch(()=>{});return refused;} pending=(async()=>{await assertHeld();await preparedCheck(snapshot,options);if(calls!==1)fail('mutation-denied','Multiple callback invocations refused');publicationProof=await actualCAS(check,object,assertHeld);return publicationProof;})();pending.catch(()=>{});return pending;};
    let returned; try { returned=await provider.compareAndSwap({repo:check.repo.root,request:object.request,lease,publish}); }
    catch {failed=true;diagnostics.push({code:'publication-failed',message:'No retry or rollback; read-only reconciliation follows'});}
    finally {open=false;}
    // A misbehaving trusted provider cannot leave publication running beyond coordination/readback.
    try {await pending;} catch {failed=true;diagnostics.push({code:'publication-failed'});}
    if(calls!==1||!publicationProof||canonicalJSON(returned??null)!==canonicalJSON(publicationProof)){failed=true;diagnostics.push({code:'publication-proof-mismatch'});}
    let actual; try{await assertHeld();actual=await reconcile(m,object.request,check);await provider.reconcile({repo:check.repo.root,request:object.request});await assertHeld();}catch{failed=true;diagnostics.push({code:'reconciliation-unavailable'}); actual={published:publicationProof?.published??null,verified:false};}
    diagnostics.push(...(actual.diagnostics??[]));
    const receipt=createManifest('delivery',{sources:m.sources,artifacts:m.artifacts,axes:m.axes,data:{...m.data,commitRequest:object.request,publication:{...actual,callbackInvocations:calls,provider:provider.identity,policy}}});
    result=envelope('delivery','commit',{outcome:failed||!actual.verified?'denied':'success',diagnostics,provenance:[proof(snapshot)],data:{manifest:receipt,published:actual.published,verified:actual.verified}});
    return result;
  }}); return completed;
}
async function verify(options) {
  const snapshot=await preparedInput(options.manifest,options,'delivery'); const m=snapshot.value; const repo=await repository(options.repo); if(repo.root!==m.data.repo) fail('input-shape','Receipt repository mismatch');
  const request=m.data.commitRequest; const diagnostics=await inspectCommit(m,request,repo.root);
  if(await gitText(repo.root,['rev-parse','--verify',request.ref])!==request.newCommit) diagnostics.push({code:'ref-mismatch'}); if(repo.ref!==request.ref) diagnostics.push({code:'symbolic-head-mismatch'});
  const taskPath=await confinedPath(m.data.root,'task.json'); const task=await taskInput(taskPath,options); if(task.sha256!==m.data.taskHash || task.value.base!==m.data.base || canonicalJSON([...task.value.paths].sort())!==canonicalJSON([...request.paths].sort())) diagnostics.push({code:'task-mismatch'});
  const candidate=await candidateInput(await confinedPath(m.data.root,'candidate.json'),options); if(candidate.sha256!==m.data.candidateHash || candidate.value.data.base!==m.data.base) diagnostics.push({code:'reviewed-candidate-mismatch'});
  for(const f of candidate.value.data.files){const a=m.artifacts.find(a=>a.path===f.path);if(!a||['blob','sha256','length','mode'].some(k=>a[k]!==f.postimage[k]))diagnostics.push({code:'reviewed-equality-mismatch',path:f.path});const old=await committedFile(repo.root,m.data.base,f.path);if(['blob','sha256','length','mode'].some(k=>old[k]!==f.preimage[k]))diagnostics.push({code:'reviewed-preimage-mismatch',path:f.path});}
  const preserved=await preservation(repo,task.value.preservationPaths,m.data.paths,m.data.base); if(preserved.sha256!==request.preservationHash) diagnostics.push({code:'preservation-mismatch'});
  return envelope('delivery','verify',{outcome:diagnostics.length?'mismatch':'success',diagnostics,provenance:[proof(snapshot)],data:{committedDelivery:!diagnostics.length,axes:m.axes,preservation:preserved}});
}
export async function execute({action,options,context}) {
  try {
    if(context?.apiVersion!==apiVersion) fail('group-contract','Unsupported API version'); const adapters=context.adapters??emptyAdapters;
    if(options['cache-root']&&!options[VALIDATION_CACHE]) { const cache=await createValidationCache({group:'delivery',action,options,adapters}); return await cache.run(()=>execute({action,options:Object.freeze({...options,[VALIDATION_CACHE]:cache}),context})); }
    if(action==='check') {const check=await preflight(options);return envelope('delivery',action,{provenance:check.provenance,data:{base:check.repo.head,ref:check.repo.ref,files:check.files.map(({bytes,...f})=>f),preservation:check.preserved,axes:check.candidate.value.axes}});}
    if(action==='prepare') return await prepare(options,adapters); if(action==='commit') return await commit(options,adapters); if(action==='verify') return await verify(options); fail('invalid-usage','Unknown delivery action');
  } catch(e) { const cleanup=cleanupDiagnostics(e); const mutation=['prepare','commit'].includes(action); return envelope('delivery',action,{outcome:mutation||cleanup.length?'denied':e instanceof KitError&&e.exitCode===1?'mismatch':'unavailable',diagnostics:[{code:e instanceof KitError?e.code:'execution-failed',message:e instanceof KitError?e.message:'Operation failed; raw diagnostics withheld'},...cleanup]}); }
}
