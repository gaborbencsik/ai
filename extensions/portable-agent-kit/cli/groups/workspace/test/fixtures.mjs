import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { canonicalJSON, sha256 } from '../../../common/core.mjs';
import { createManifest } from '../../../common/manifests.mjs';
import { createAdapters } from '../../../common/adapters.mjs';
import { blobId, gitEnvironment } from '../git.mjs';
export function command(repo,args,input) { return execFileSync('git',['-C',repo,...args],{input,env:gitEnvironment({GIT_AUTHOR_DATE:'1700000000 +0000',GIT_COMMITTER_DATE:'1700000000 +0000'}),encoding:'utf8'}).trim(); }
export async function put(file,value) { await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,typeof value==='object'&&!Buffer.isBuffer(value)?canonicalJSON(value)+'\n':value);return file; }
export async function fixture(t,{split=false,missingIndex=false}={}) {
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'agent-kit-owned-')); t.after(()=>fs.rm(root,{recursive:true,force:true})); const repo=path.join(root,'repo');await fs.mkdir(repo);
  command(repo,['init','--template=','-b','fixture']);command(repo,['config','user.name','Fixture']);command(repo,['config','user.email','fixture@example.invalid']);
  for(const [p,v] of Object.entries({'a.txt':'one\ntwo\n','nested/b.txt':'three\nfour\n','dirty/nested.txt':'original\n','staged.txt':'original\n','.gitignore':'ignored/\n'}))await put(path.join(repo,p),v);
  command(repo,['add','.']);command(repo,['commit','-m','synthetic fixture']); const base=command(repo,['rev-parse','HEAD']);
  await put(path.join(repo,'staged.txt'),'staged change\n');command(repo,['add','staged.txt']);await put(path.join(repo,'dirty/nested.txt'),'dirty change\n');await put(path.join(repo,'untracked/deep/file.txt'),'untracked\n');await put(path.join(repo,'ignored/private.txt'),'ignored\n');await put(path.join(repo,'a.txt'),'target deliberately dirty\n');
  if(split) command(repo,['update-index','--split-index']);if(missingIndex) await fs.unlink(path.join(repo,'.git/index'));
  const output=path.join(root,'workspace'); const prepared=path.join(root,'delivery');await fs.mkdir(output);await fs.mkdir(prepared);
  const task={version:'1.0.0',operationId:'fixture-operation',base,paths:['a.txt','nested/b.txt'],preservationPaths:['dirty/nested.txt','staged.txt','ignored/private.txt']};const taskFile=await put(path.join(root,'task.json'),task);
  const sources=[];const artifacts=[];const files=[];
  for(const p of task.paths) {const old=Buffer.from(command(repo,['show',`${base}:${p}`])+'\n'); const bytes=Buffer.from(p==='a.txt'?'one\nTWO\n':'three\nFOUR\n');const preimage={blob:blobId(old),sha256:sha256(old),length:old.length,mode:'100644'};const postimage={blob:blobId(bytes),sha256:sha256(bytes),length:bytes.length,mode:p==='a.txt'?'100755':'100644'};sources.push({identity:`${base}:${p}`,kind:'committed',commit:base,sha256:preimage.sha256});artifacts.push({path:p,...preimage,role:'source',sourceIdentity:`${base}:${p}`});files.push({path:p,preimage,postimage,contentBase64:bytes.toString('base64'),patch:`--- a/${p}\n+++ b/${p}\n@@ -1,2 +1,2 @@\n ${old.toString().split('\n')[0]}\n-${old.toString().split('\n')[1]}\n+${bytes.toString().split('\n')[1]}\n`});}
  const workspace=createManifest('workspace',{sources,artifacts,data:{root:output,repo,base,dependencies:[],excludedState:['shared-index','dirty-worktree','ignored','untracked'],taskHash:sha256(canonicalJSON(task)+'\n')}});const manifest=await put(path.join(root,'workspace.json'),workspace);
  const candidate=createManifest('candidate',{sources,artifacts:files.map(f=>({path:f.path,...f.postimage,role:'candidate',sourceIdentity:`${base}:${f.path}`})),data:{base,files}});const candidateFile=await put(path.join(root,'candidate.json'),candidate);
  return {root,repo,base,output,prepared,task,taskFile,workspace,manifest,candidate,candidateFile};
}
// Deliberately synthetic trusted in-process authority. Never installed/exported as a production default.
export function trusted(f,{onHeld,cas,policyChange,deny=false}={}) {
  let held=false;let calls=0;
  const authorization={version:'1.0.0',identity:'test-only-bound-authority',authenticate:async({locator,request})=>!deny&&locator==='trusted-test'&&request.base===f.base&&request.paths.every(p=>[f.output,f.prepared,f.repo].includes(p))&&['workspace.create','delivery.prepare','delivery.commit'].includes(request.operation)?{synthetic:true}:null,acquire:async()=>{held=true;return {fixture:f.root};},assertHeld:async()=>{calls++;if(await onHeld?.(calls)===false)held=false;return held;},release:async()=>{held=false;}};
  const person={name:'Fixture',email:'fixture@example.invalid',date:'1700000000 +0000'};
  const gitPublication={version:'1.0.0',identity:'test-only-git-policy',validatePolicy:async()=>({...{version:'1.0.0',ref:'refs/heads/fixture',author:person,committer:person,hooks:'none',signing:'none',objectWrites:true,refUpdate:'expected-old-head',worktreeWrites:false},...policyChange}),compareAndSwap:async(arg)=>{if(!held)throw new Error('lease lost');return cas?cas(arg):arg.publish();},reconcile:async()=>{if(!held)throw new Error('lease lost');return {synthetic:true};}};
  return createAdapters({authorization,gitPublication});
}
export const context=adapters=>({apiVersion:'1.0.0',adapters});
export const writeOptions={'allow-write':true,approval:'trusted-test'};
export const workspaceOptions=f=>({task:f.taskFile,manifest:f.manifest,'source-root':f.repo,'output-root':f.output,...writeOptions});
export const deliveryOptions=f=>({task:f.taskFile,repo:f.repo,base:f.base,candidate:f.candidateFile,'output-root':f.prepared,...writeOptions});
