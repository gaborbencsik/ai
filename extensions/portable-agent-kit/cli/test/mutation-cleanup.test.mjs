// Shared review #2 regressions. No group imports or live publication: disposable
// native Git and synthetic two-document callback contracts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { KitError, envelope, sha256, canonicalJSON, render, exitFor } from '../common/core.mjs';
import { createAdapters, withMutation, MutationCleanupError, mutationCleanupDiagnostic } from '../common/adapters.mjs';
import { runCLI } from '../common/cli.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'agent-kit-cleanup-'));
  t.after(() => fs.rm(root, { recursive:true, force:true })); return root;
}
const requestFor = (root, operation) => ({ version:'1.0.0', operationId:'synthetic-release-failure', operation, paths:[root], base:'synthetic-base', inputHashes:[sha256('synthetic-source')], purpose:'publication' });
const write = { 'allow-write':true, approval:'synthetic-only' };
function authority(events, { releaseFails=true }={}) {
  let held=false;
  return createAdapters({ authorization:{version:'1.0.0',identity:'synthetic-cleanup-test-only',
    async authenticate(){events.push('authenticate');return {testOnly:true};},
    async acquire(){events.push('acquire');held=true;return {testOnly:true};},
    async assertHeld(){events.push('assertHeld');return held;},
    async release(){events.push('release');if(releaseFails)throw Error('PRIVATE_RELEASE_PAYLOAD token=not-to-be-exposed');held=false;}
  } });
}
// Representative group boundary: consume only the known callback envelope, never
// serialize the Error or an arbitrary provider object. Production group adaptation
// is separately owned; this helper is test-only, not a default authority/adapter.
function preserveCallbackEnvelope(error) {
  assert.ok(error instanceof MutationCleanupError);
  const result=error.completedResult;
  return {...result,outcome:'denied',diagnostics:[...result.diagnostics,error.diagnostic]};
}
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',
  GIT_AUTHOR_NAME:'Synthetic fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_AUTHOR_DATE:'1700000000 +0000',
  GIT_COMMITTER_NAME:'Synthetic fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid',GIT_COMMITTER_DATE:'1700000000 +0000'
};
const git=(repo,args,input)=>execFileSync('git',['-C',repo,...args],{env:gitEnv,input,encoding:'utf8',timeout:10000}).trim();

test('review #2 shared: successful native Git CAS/readback survives failed release with exit2 and no retry',async t=>{
  const root=await fixture(t);const repo=path.join(root,'repo');await fs.mkdir(repo);
  git(repo,['init','--quiet','--template=','-b','fixture']);
  await fs.writeFile(path.join(repo,'pair-a.txt'),'old-a\n');await fs.writeFile(path.join(repo,'pair-b.txt'),'old-b\n');
  git(repo,['add','--','pair-a.txt','pair-b.txt']);const oldTree=git(repo,['write-tree']);const oldHead=git(repo,['commit-tree',oldTree],'synthetic baseline\n');
  git(repo,['update-ref','refs/heads/fixture',oldHead]);
  await fs.writeFile(path.join(repo,'pair-a.txt'),'new-a\n');await fs.writeFile(path.join(repo,'pair-b.txt'),'new-b\n');
  git(repo,['add','--','pair-a.txt','pair-b.txt']);const newTree=git(repo,['write-tree']);const newHead=git(repo,['commit-tree',newTree,'-p',oldHead],'synthetic candidate\n');
  const events=[];const adapters=authority(events);let callbackResult,casCount=0;
  let output='';
  const code=await runCLI(['delivery','commit','--manifest',path.join(root,'synthetic-prepared.json'),'--repo',repo,'--message','synthetic fixture','--allow-write','--approval','synthetic-only'],{
    adapters,output:text=>{output+=text;},load:async()=>async()=>{
      try{
        return await withMutation({options:write,request:requestFor(repo,'delivery.commit'),adapters,freshCheck:async()=>assert.equal(git(repo,['rev-parse','HEAD']),oldHead),publish:async({assertHeld})=>{
          await assertHeld();events.push('publish');casCount++;
          git(repo,['update-ref','--no-deref','refs/heads/fixture',newHead,oldHead]);
          await assertHeld();assert.equal(git(repo,['rev-parse','HEAD']),newHead);assert.equal(git(repo,['show','-s','--format=%P',newHead]),oldHead);
          assert.equal(git(repo,['rev-parse',newHead+'^{tree}']),newTree);
          assert.equal(git(repo,['show',newHead+':pair-a.txt']),'new-a');assert.equal(git(repo,['show',newHead+':pair-b.txt']),'new-b');
          events.push('readback');
          callbackResult=envelope('delivery','commit',{data:{published:true,verified:true,receipt:{commit:newHead,parent:oldHead,tree:newTree,files:['pair-a.txt','pair-b.txt']}}});
          return callbackResult;
        }});
      }catch(error){assert.equal(error.completedResult,callbackResult);return preserveCallbackEnvelope(error);}
    }
  });
  assert.equal(code,2);const result=JSON.parse(output);assert.equal(result.outcome,'denied');assert.equal(result.data.published,true);assert.equal(result.data.verified,true);
  assert.deepEqual(result.data.receipt,callbackResult.data.receipt);assert.equal(result.diagnostics[0].code,'coordination-release-failed');
  assert.equal(casCount,1);assert.equal(events.filter(e=>e==='release').length,1);assert.ok(events.indexOf('readback')<events.indexOf('release'));
  assert.equal(git(repo,['rev-parse','HEAD']),newHead);assert.equal(git(repo,['remote']),'');assert.ok(!output.includes('PRIVATE_RELEASE_PAYLOAD'));
});

async function durableJSON(file,value){const handle=await fs.open(file,'wx',0o600);try{await handle.writeFile(canonicalJSON(value)+'\n');await handle.sync();}finally{await handle.close();}}
async function syncDirectory(directory){const handle=await fs.open(directory,'r');try{await handle.sync();}finally{await handle.close();}}
test('review #2 shared: complete bookkeeping callback receipt/readbacks survive whole-guard release failure',async t=>{
  const root=await fixture(t);const events=[];const adapters=authority(events);const paths=['input.json','catalog.json'].map(p=>path.join(root,p));
  const values=[{history:[{targetOutcome:null,reference:'synthetic-old'},{targetOutcome:null,reference:'synthetic-new'}]},{verification:{result:null,evidence:['synthetic-new']}}];
  for(const file of paths)await fs.writeFile(file,'{}\n');
  let result,publicationCount=0,error;
  try{
    await withMutation({options:write,request:requestFor(root,'bookkeeping.apply'),adapters,freshCheck:async()=>{},publish:async({assertHeld})=>{
      events.push('publish');publicationCount++;
      const files=[];
      for(let i=0;i<paths.length;i++){
        await assertHeld();const stage=paths[i]+'.stage';await durableJSON(stage,values[i]);await fs.rename(stage,paths[i]);await syncDirectory(root);
        const bytes=await fs.readFile(paths[i]);assert.deepEqual(JSON.parse(bytes),values[i]);files.push({path:paths[i],candidateHash:sha256(bytes),readbackHash:sha256(bytes),published:true});
      }
      const journal={state:'completed',files};const journalPath=path.join(root,'journal.json');await durableJSON(journalPath,journal);await syncDirectory(root);
      assert.deepEqual(JSON.parse(await fs.readFile(journalPath)),journal);await assertHeld();events.push('readback');
      result=envelope('bookkeeping','apply',{data:{receipt:{journalPath,journal},publication:'completed-per-file-durable-readback',globalAtomicity:false,targetOutcome:null}});
      return result; // Critical: the whole guard must receive the receipt, not an outer-only side effect.
    }});
    assert.fail('Release must report uncertainty');
  }catch(e){error=e;}
  assert.ok(error instanceof MutationCleanupError);assert.equal(error.completedResult,result);assert.equal(error.exitCode,2);
  const receiptEnvelope=preserveCallbackEnvelope(error);assert.equal(exitFor(receiptEnvelope),2);assert.equal(receiptEnvelope.data,result.data);
  assert.equal(receiptEnvelope.data.receipt.journal.state,'completed');assert.equal(receiptEnvelope.data.globalAtomicity,false);
  for(const file of result.data.receipt.journal.files)assert.equal(sha256(await fs.readFile(file.path)),file.readbackHash);
  assert.equal(publicationCount,1);assert.equal(events.filter(e=>e==='release').length,1);assert.ok(events.indexOf('readback')<events.indexOf('release'));
  const output=render(receiptEnvelope);assert.ok(output.includes('coordination-release-failed'));assert.ok(!output.includes('PRIVATE_RELEASE_PAYLOAD'));
});

test('review #2 shared: body failure plus failed release retains exact frozen primary Error, no publication/retry',async t=>{
  const root=await fixture(t);const primary=Object.freeze(new KitError('synthetic-primary-mismatch','Primary validation failed',1));const events=[];const adapters=authority(events);let publishes=0;
  await assert.rejects(withMutation({options:write,request:requestFor(root,'synthetic.failure'),adapters,freshCheck:async()=>{},publish:async()=>{publishes++;throw primary;}}),error=>{
    assert.equal(error,primary);assert.equal(error.code,'synthetic-primary-mismatch');assert.equal(error.exitCode,1);
    assert.equal(error instanceof MutationCleanupError,false);assert.equal(mutationCleanupDiagnostic(error).code,'coordination-release-failed');return true;
  });
  assert.equal(publishes,1);assert.equal(events.filter(e=>e==='release').length,1);assert.deepEqual(await fs.readdir(root),[]);
  assert.equal(Object.hasOwn(primary,'completedResult'),false);assert.equal(Object.isFrozen(mutationCleanupDiagnostic(primary)),true);
});

test('review #2 shared: CLI primary diagnostic is retained and secondary release failure forces exit2',async t=>{
  const root=await fixture(t);const primary=Object.freeze(new KitError('synthetic-primary-mismatch','Primary validation failed',1));const events=[];const adapters=authority(events);let output='';let publishCalls=0;
  const code=await runCLI(['evidence','pack','--manifest','synthetic','--source-root',root,'--output-root',path.join(root,'out'),'--allow-write','--approval','synthetic-only'],{
    adapters,output:text=>{output+=text;},load:async()=>async()=>withMutation({options:write,request:requestFor(root,'evidence.pack'),adapters,freshCheck:async()=>{throw primary;},publish:async()=>{publishCalls++;}})
  });
  assert.equal(code,2);const result=JSON.parse(output);assert.equal(result.outcome,'denied');assert.deepEqual(result.diagnostics.map(d=>d.code),['synthetic-primary-mismatch','coordination-release-failed']);
  assert.equal(publishCalls,0);assert.equal(events.filter(e=>e==='release').length,1);assert.ok(!output.includes('PRIVATE_RELEASE_PAYLOAD'));assert.deepEqual(await fs.readdir(root),[]);
});

test('review #2 shared: unchanged success and primary failure behavior when release succeeds',async t=>{
  const root=await fixture(t);const result={synthetic:true};const events=[];const adapters=authority(events,{releaseFails:false});
  assert.equal(await withMutation({options:write,request:requestFor(root,'synthetic.success'),adapters,freshCheck:async()=>{},publish:async()=>result}),result);
  const primary=Object.freeze(Error('PRIVATE_PRIMARY_PAYLOAD'));assert.equal(mutationCleanupDiagnostic(primary),null);
  await assert.rejects(withMutation({options:write,request:requestFor(root,'synthetic.failure'),adapters:authority([],{releaseFails:false}),freshCheck:async()=>{},publish:async()=>{throw primary;}}),error=>error===primary);
  assert.equal(mutationCleanupDiagnostic(primary),null);assert.equal(events.filter(e=>e==='release').length,1);
});

test('review #2 shared: undefined completed return is distinct from body failure; Error receipt is not serialized',async t=>{
  const root=await fixture(t);const events=[];
  await assert.rejects(withMutation({options:write,request:requestFor(root,'synthetic.success'),adapters:authority(events),freshCheck:async()=>{},publish:async()=>undefined}),error=>{
    assert.ok(error instanceof MutationCleanupError);assert.equal(error.completedResult,undefined);return true;
  });
  const arbitrary={credentials:'PRIVATE_COMPLETED_RECEIPT'};const error=new MutationCleanupError(arbitrary);
  assert.equal(error.completedResult,arbitrary);assert.ok(!JSON.stringify(error).includes('PRIVATE_COMPLETED_RECEIPT'));
  assert.equal(error.code,'coordination-release-failed');assert.equal(mutationCleanupDiagnostic(error),error.diagnostic);
  assert.equal(events.filter(e=>e==='release').length,1);
});

test('review #2 shared: primitive body throws are preserved even when release also throws',async t=>{
  const root=await fixture(t);const events=[];let caught=false;
  try{await withMutation({options:write,request:requestFor(root,'synthetic.failure'),adapters:authority(events),freshCheck:async()=>{},publish:async()=>{throw undefined;}});}catch(error){caught=true;assert.equal(error,undefined);assert.equal(mutationCleanupDiagnostic(error),null);}
  assert.equal(caught,true);assert.equal(events.filter(e=>e==='release').length,1);
});
