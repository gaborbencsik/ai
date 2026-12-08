import * as fs from 'node:fs/promises';
import path from 'node:path';
import { canonicalPath, exactKeys, fail, canonicalJSON } from '../../common/core.mjs';
import { validateCommitRequest } from '../../common/manifests.mjs';
import { git, gitText, objectId, committedFile, repository, preservation } from '../workspace/git.mjs';
export function isolated(root, repo) { return { GIT_INDEX_FILE:path.join(root,'index'), GIT_ALTERNATE_OBJECT_DIRECTORIES:path.join(repo.control,'objects') }; }
export function storeArgs(root, args) { return ['--git-dir',path.join(root,'store'),...args]; }
export async function createTree(check, root) {
  const env=isolated(root,check.repo); await git(root,['init','--bare','--template=','--object-format='+check.repo.format,path.join(root,'store')]);
  await git(root,storeArgs(root,['read-tree',check.repo.head]),{env});
  for(const f of check.files) { const blob=await gitText(root,storeArgs(root,['hash-object','-w','--stdin']),{input:f.bytes,env}); if(blob!==f.blob) fail('mutation-denied','Prepared blob identity mismatch'); await git(root,storeArgs(root,['update-index','--add','--cacheinfo',`${f.mode},${blob},${f.path}`]),{env}); }
  return objectId(await gitText(root,storeArgs(root,['write-tree']),{env}));
}
function person(value) { exactKeys(value,['name','email','date']); if(Object.values(value).some(v=>typeof v!=='string'||!v||/[\x00-\x1f\x7f<>]/.test(v))||!/^\d+ [+-]\d{4}$/.test(value.date)) fail('unavailable-policy','Explicit supported Git identity/date required'); }
export function validatePolicy(value, ref) {
  exactKeys(value,['version','ref','author','committer','hooks','signing','objectWrites','refUpdate','worktreeWrites']);
  if(value.version!=='1.0.0'||value.ref!==ref||!ref?.startsWith('refs/heads/')||value.hooks!=='none'||value.signing!=='none'||value.objectWrites!==true||value.refUpdate!=='expected-old-head'||value.worktreeWrites!==false) fail('unavailable-policy','Unsupported signing/hooks/ref/write policy; no silent bypass'); person(value.author); person(value.committer); return value;
}
export async function commitObject(m,check,message,policy) {
  if(typeof message!=='string'||!message||message.includes('\0')||Buffer.byteLength(message)>65536) fail('input-shape','Bounded explicit commit message required');
  const root=await canonicalPath(m.data.root); const env={...isolated(root,check.repo),GIT_AUTHOR_NAME:policy.author.name,GIT_AUTHOR_EMAIL:policy.author.email,GIT_AUTHOR_DATE:policy.author.date,GIT_COMMITTER_NAME:policy.committer.name,GIT_COMMITTER_EMAIL:policy.committer.email,GIT_COMMITTER_DATE:policy.committer.date};
  const tree=await gitText(root,storeArgs(root,['write-tree']),{env}); if(tree!==m.data.tree) fail('mutation-denied','Isolated prepared tree changed');
  await verifyTree(m,check,root,env);
  const commit=objectId(await gitText(root,storeArgs(root,['-c','commit.gpgSign=false','commit-tree',tree,'-p',m.data.base]),{env,input:message+'\n'}));
  const request=validateCommitRequest({version:'1.0.0',operationId:m.data.operationId,ref:m.data.ref,expectedOldHead:m.data.base,newCommit:commit,expectedParent:m.data.base,expectedTree:tree,paths:m.data.paths,preservationHash:m.data.preservation.sha256});
  if ((await inspectCommit(m,request,root,env)).length) fail('mutation-denied','New commit identity verification failed'); return {request,env,root};
}
export async function verifyTree(m, check, root, env) {
  const changed=(await git(root,storeArgs(root,['diff-tree','--no-commit-id','--name-only','-r','-z',m.data.base,m.data.tree]),{env})).bytes.toString('utf8').split('\0').filter(Boolean).sort();
  if(canonicalJSON(changed)!==canonicalJSON([...m.data.paths].sort())) fail('mutation-denied','Isolated tree must change exactly approved pair');
  for(const f of check.files) { const a=await committedFile(root,m.data.tree,f.path,67108864,{...env,GIT_DIR:path.join(root,'store')}); if(['blob','sha256','length','mode'].some(k=>a[k]!==f[k])) fail('mutation-denied','Prepared tree disagrees with reviewed files'); }
}
export async function inspectCommit(m,request,root,env={}) {
  const args=env.GIT_INDEX_FILE?storeArgs(root,['show','-s','--format=%P%n%T',request.newCommit]):['show','-s','--format=%P%n%T',request.newCommit];
  const [parent,tree]= (await gitText(root,args,{env})).split('\n'); const diagnostics=[];
  if(parent!==request.expectedParent) diagnostics.push({code:'parent-mismatch'}); if(tree!==request.expectedTree) diagnostics.push({code:'tree-mismatch'});
  const deltaArgs=['diff-tree','--no-commit-id','--name-only','-r','-z',request.expectedParent,request.newCommit];
  const changed=(await git(root,env.GIT_INDEX_FILE?storeArgs(root,deltaArgs):deltaArgs,{env})).bytes.toString('utf8').split('\0').filter(Boolean).sort();
  if(canonicalJSON(changed)!==canonicalJSON([...request.paths].sort())) diagnostics.push({code:'scope-mismatch',paths:changed});
  for(const a of m.artifacts) { const source=await committedFile(root,request.newCommit,a.path,67108864,env.GIT_INDEX_FILE?{...env,GIT_DIR:path.join(root,'store')}:env); if(['blob','sha256','length','mode'].some(k=>source[k]!==a[k])) diagnostics.push({code:'committed-mismatch',path:a.path}); }
  return diagnostics;
}
export async function importObjects(check,object,assertHeld) {
  const names=(await git(object.root,storeArgs(object.root,['rev-list','--objects','--no-object-names',object.request.newCommit,'^'+object.request.expectedOldHead]),{env:object.env,maxBytes:16777216})).bytes.toString('utf8').trim().split('\n').filter(Boolean);
  if(names.length>10000) fail('input-bound','New object count exceeds bound');
  for(const name of names) { await assertHeld(); objectId(name); const type=await gitText(object.root,storeArgs(object.root,['cat-file','-t',name]),{env:object.env}); if(!['blob','tree','commit'].includes(type)) fail('mutation-denied','Unsupported object type'); const bytes=(await git(object.root,storeArgs(object.root,['cat-file',type,name]),{env:object.env})).bytes; const target=path.join(check.repo.control,'objects',name.slice(0,2),name.slice(2));await canonicalPath(path.dirname(target),{allowMissing:true});try{const stat=await fs.lstat(target);if(stat.isSymbolicLink()||stat.nlink>1)fail('mutation-denied','Aliased object publication path unsupported');}catch(e){if(e.code!=='ENOENT')throw e;}const imported=await gitText(check.repo.root,['hash-object','-w','-t',type,'--stdin'],{input:bytes}); if(imported!==name) fail('recovery-required','Imported object identity mismatch'); }
}
export async function actualCAS(check,object,assertHeld) {
  const request=object.request; await assertHeld(); const current=await repository(check.repo.root);
  const direct=await git(check.repo.root,['symbolic-ref','-q',request.ref],{allowed:[0,1]});
  if(current.ref!==request.ref||current.head!==request.expectedOldHead||direct.code!==1||await gitText(check.repo.root,['rev-parse','--verify',request.ref])!==request.expectedOldHead) fail('mutation-denied','Symbolic HEAD/approved direct branch changed');
  if((await preservation(current,check.task.value.preservationPaths,request.paths,request.expectedOldHead)).sha256!==request.preservationHash) fail('mutation-denied','Shared state changed before CAS');
  await importObjects(check,object,assertHeld); await assertHeld();
  const branch=await repository(check.repo.root);const stillDirect=await git(check.repo.root,['symbolic-ref','-q',request.ref],{allowed:[0,1]});
  if(branch.ref!==request.ref||branch.head!==request.expectedOldHead||stillDirect.code!==1||(await preservation(branch,check.task.value.preservationPaths,request.paths,request.expectedOldHead)).sha256!==request.preservationHash)fail('mutation-denied','Branch or shared state changed before ref publication');
  await assertHeld();
  // Atomic expected-old update of the exact direct branch, never ambiguous HEAD dereferencing.
  await canonicalPath(path.dirname(path.join(check.repo.control,request.ref)),{allowMissing:true});
  const refPath=path.join(check.repo.control,request.ref); try{const stat=await fs.lstat(refPath);if(stat.isSymbolicLink()||stat.nlink>1)fail('mutation-denied','Aliased branch file unsupported');}catch(e){if(e.code!=='ENOENT')throw e;}
  for(const member of ['logs/HEAD',`logs/${request.ref}`]){const target=path.join(check.repo.control,member);await canonicalPath(path.dirname(target),{allowMissing:true});try{const stat=await fs.lstat(target);if(stat.isSymbolicLink()||stat.nlink>1)fail('mutation-denied','Aliased reflog publication path unsupported');}catch(e){if(e.code!=='ENOENT')throw e;}}
  // Explicit policy hooks:none permits native hook disabling; commit-tree does not emulate ordinary commit hooks.
  await git(check.repo.root,['-c','core.hooksPath=/dev/null','update-ref','--no-deref',request.ref,request.newCommit,request.expectedOldHead]);
  return {ref:request.ref,expectedOldHead:request.expectedOldHead,newCommit:request.newCommit,published:true};
}
export async function reconcile(m,request,check) {
  const current=await repository(check.repo.root); const ref=await gitText(check.repo.root,['rev-parse','--verify',request.ref]);
  const diagnostics=ref===request.newCommit?await inspectCommit(m,request,check.repo.root):[{code:'ref-mismatch'}];
  if(current.ref!==request.ref) diagnostics.push({code:'symbolic-head-mismatch'});
  const preserved=await preservation(current,check.task.value.preservationPaths,request.paths,request.expectedOldHead); if(preserved.sha256!==request.preservationHash) diagnostics.push({code:'preservation-mismatch'});
  return {published:ref===request.newCommit,ref,head:current.head,verified:ref===request.newCommit&&!diagnostics.length,diagnostics,preservation:preserved};
}
