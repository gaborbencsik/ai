import path from 'node:path';
import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { immutableSchema } from '../workspace/cache.mjs';
import { canonicalJSON, exactKeys, fail, sha256, confinedPath, canonicalPath, readSnapshot } from '../../common/core.mjs';
import { createManifest, validateCommitRequest } from '../../common/manifests.mjs';
import { taskInput, manifestInput, artifact } from '../workspace/contracts.mjs';
import { repository, objectId, safeMember, committedFile, blobId, preservation, proof, assertIgnoredCoverage } from '../workspace/git.mjs';
import { reconstruct } from './patch.mjs';
const SCHEMA=fileURLToPath(new URL('./schema.json',import.meta.url));
async function validateData(m,snapshot,options){if(!(await immutableSchema({kind:m.kind,data:m.data},SCHEMA,snapshot.sha256,options)).valid)fail('input-shape','Unsupported agent-kit delivery data contract');}
function identity(value) { exactKeys(value,['blob','sha256','length','mode']); objectId(value.blob); if(!/^[a-f0-9]{64}$/.test(value.sha256)||!Number.isSafeInteger(value.length)||value.length<0||!['100644','100755'].includes(value.mode)) fail('input-shape','Invalid file identity'); }
export async function candidateInput(file, options) {
  const snapshot=await manifestInput(file,'candidate',options); const m=snapshot.value; exactKeys(m.data,['base','files']); objectId(m.data.base);
  if(!Array.isArray(m.data.files)||m.data.files.length!==2) fail('scope-mismatch','Delivery requires exact two files',1);
  for(const f of m.data.files) { exactKeys(f,['path','preimage','postimage','contentBase64','patch']); safeMember(f.path); identity(f.preimage); identity(f.postimage); if(typeof f.contentBase64!=='string'||typeof f.patch!=='string') fail('input-shape','Explicit candidate bytes/patch required'); const bytes=Buffer.from(f.contentBase64,'base64'); if(bytes.toString('base64')!==f.contentBase64) fail('input-shape','Canonical Base64 required'); if(bytes.length!==f.postimage.length||sha256(bytes)!==f.postimage.sha256) fail('candidate-mismatch','Candidate bytes/hash/length mismatch',1); }
  if(new Set(m.data.files.map(f=>f.path)).size!==2||m.data.files.some((f,i)=>m.data.files.some((g,j)=>i!==j&&g.path.startsWith(f.path+'/')))) fail('input-shape','Overlapping file pair');
  if(m.artifacts.length!==2||m.data.files.some(f=>!m.artifacts.some(a=>a.path===f.path&&a.blob===f.postimage.blob&&a.sha256===f.postimage.sha256&&a.length===f.postimage.length&&a.mode===f.postimage.mode))) fail('candidate-mismatch','Reviewed artifact identities disagree',1);
  await validateData(m,snapshot,options); return snapshot;
}
export async function preflight(options) {
  const task=await taskInput(options.task,options); const candidate=await candidateInput(options.candidate,options); const repo=await repository(options.repo); objectId(options.base);
  if(task.value.paths.length!==2||canonicalJSON([...task.value.paths].sort())!==canonicalJSON([...candidate.value.data.files.map(f=>f.path)].sort())) fail('scope-mismatch','Candidate differs from approved pair',1);
  if(repo.head!==options.base||task.value.base!==options.base||candidate.value.data.base!==options.base) fail('base-mismatch','Explicit committed base/current HEAD mismatch',1);
  const files=[];
  for(const f of candidate.value.data.files) {
    const source=await committedFile(repo.root,options.base,f.path,options['max-input-bytes']); if(['blob','sha256','length','mode'].some(k=>source[k]!==f.preimage[k])) fail('preimage-mismatch','Reviewed preimage differs from committed base',1);
    const bytes=Buffer.from(f.contentBase64,'base64'); if(blobId(bytes,repo.format)!==f.postimage.blob) fail('candidate-mismatch','Candidate Git blob identity mismatch',1);
    if(!reconstruct(source.bytes,f.patch,f.path).equals(bytes)) fail('patch-mismatch','Reconstructed bytes differ from reviewed candidate',1);
    files.push({path:f.path,...f.postimage,bytes});
  }
  const preserved=await preservation(repo,task.value.preservationPaths,task.value.paths,options.base);
  return {task,candidate,repo,files,preserved,provenance:[proof(task),proof(candidate)]};
}
export function preparedManifest(check, root, tree) {
  return createManifest('prepared',{sources:[{identity:check.task.path,kind:'snapshot',sha256:check.task.sha256},{identity:check.candidate.path,kind:'snapshot',sha256:check.candidate.sha256}],artifacts:check.files.map(f=>artifact(f,`${check.repo.head}:${f.path}`,'candidate')),axes:check.candidate.value.axes,data:{operationId:check.task.value.operationId,root,repo:check.repo.root,base:check.repo.head,ref:check.repo.ref,tree,taskHash:check.task.sha256,candidateHash:check.candidate.sha256,preservation:check.preserved,paths:check.task.value.paths}});
}
export async function preparedInput(file, options, kind='prepared') {
  const snapshot=await manifestInput(file,kind,options); const m=snapshot.value; exactKeys(m.data,['operationId','root','repo','base','ref','tree','taskHash','candidateHash','preservation','paths'],kind==='delivery'?['commitRequest','publication']:[]); objectId(m.data.base); objectId(m.data.tree);
  if(typeof m.data.operationId!=='string'||!m.data.operationId||typeof m.data.root!=='string'||typeof m.data.repo!=='string'||!Array.isArray(m.data.paths)||m.data.paths.length!==2||new Set(m.data.paths).size!==2||m.artifacts.length!==2||m.data.paths.some(p=>!m.artifacts.some(a=>a.path===p&&a.blob))||![m.data.taskHash,m.data.candidateHash,m.data.preservation?.sha256].every(h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h))) fail('input-shape','Invalid exact-pair prepared DTO'); m.data.paths.forEach(safeMember);
  if(kind==='delivery') { validateCommitRequest(m.data.commitRequest); if(m.data.commitRequest.expectedOldHead!==m.data.base||m.data.commitRequest.expectedTree!==m.data.tree||m.data.commitRequest.ref!==m.data.ref||m.data.commitRequest.operationId!==m.data.operationId||m.data.commitRequest.preservationHash!==m.data.preservation.sha256||canonicalJSON([...m.data.commitRequest.paths].sort())!==canonicalJSON([...m.data.paths].sort())) fail('input-shape','Commit request disagrees with receipt'); }
  await validateData(m,snapshot,options); assertIgnoredCoverage(m.data.preservation);
  const {sha256:preservationHash,...preservationData}=m.data.preservation; if(sha256(canonicalJSON(preservationData))!==preservationHash)fail('input-shape','Preservation record digest mismatch');
  return snapshot;
}
export async function preparedCheck(snapshot, options) {
  const m=snapshot.value; const root=await canonicalPath(m.data.root);
  let entries=0;const inspect=async(dir)=>{for(const name of await fs.readdir(dir)){if(++entries>10000)fail('input-bound','Prepared entry count exceeds bound');const target=path.join(dir,name);const s=await fs.lstat(target);if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile())||(s.isFile()&&s.nlink>1))fail('unsafe-input','Aliased prepared helpers unsupported');if(s.isDirectory())await inspect(target);}};await inspect(root);
  const task=await confinedPath(root,'task.json'); const candidate=await confinedPath(root,'candidate.json');
  const check=await preflight({...options,task,candidate,base:m.data.base});
  if(check.repo.root!==m.data.repo||check.repo.ref!==m.data.ref||check.task.sha256!==m.data.taskHash||check.candidate.sha256!==m.data.candidateHash||check.preserved.sha256!==m.data.preservation.sha256||check.task.value.operationId!==m.data.operationId) fail('mutation-denied','Prepared input or preserved state changed');
  for(const f of check.files) { const a=m.artifacts.find(a=>a.path===f.path); const actual=await readSnapshot(await confinedPath(root,`content/${f.path}`),{rejectHardlinks:true,maxBytes:options['max-input-bytes']??16777216}); if(!a||['blob','mode','sha256','length'].some(k=>a[k]!==f[k])||actual.sha256!==f.sha256||actual.length!==f.length||((actual.mode&0o111)?'100755':'100644')!==f.mode) fail('mutation-denied','Prepared content changed'); }
  return check;
}
