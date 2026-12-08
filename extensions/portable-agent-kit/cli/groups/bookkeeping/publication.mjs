import * as fs from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';
import { assertWritePath, canonicalPath, memberPath, readSnapshot, sha256, canonicalJSON, fail } from '../../common/core.mjs';
import { validateJournal, classifyRecovery } from '../../common/manifests.mjs';

// Internal publication mechanism. Authentication, coordination and durability policy
// are mandatory caller prerequisites, not authority established by this module.
export function publicationPaths({ files, journalPath, operationId }) {
  const suffix = sha256(operationId);
  return { stages: files.map(f => `${f.path}.agent-kit-${suffix}.candidate`), journalStage: `${journalPath}.agent-kit-${suffix}.candidate` };
}
async function syncDirectory(dir, io = fs) {
  const handle = await io.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}
async function exclusiveFile(file, bytes, mode, assertHeld, io) {
  await assertHeld(); await assertWritePath(file);
  const handle = await io.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try { await handle.writeFile(bytes); await handle.chmod(mode); await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(path.dirname(file), io);
}
async function syncRecoveredCandidate(file, candidateHash, assertHeld, io) {
  await assertHeld();
  const before = await readSnapshot(file.path, { rejectHardlinks: true });
  if (before.sha256 !== candidateHash || before.mode !== file.mode) fail('recovery-required', 'Recovered candidate changed before durable sync');
  const handle = await io.open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    if (!stat.isFile() || stat.nlink !== 1n || identity !== before.identity) fail('recovery-required', 'Recovered candidate descriptor differs');
    await handle.sync();
  } finally { await handle.close(); }
  await assertHeld();
  await syncDirectory(path.dirname(file.path), io);
  await assertHeld();
  const readback = await readSnapshot(file.path, { rejectHardlinks: true });
  if (readback.sha256 !== candidateHash || readback.mode !== file.mode || readback.identity !== before.identity) fail('recovery-required', 'Recovered durable candidate readback differs');
  return readback;
}
async function replace(file, staged, assertHeld, { targetHash, stageHash, mode }, io) {
  await assertHeld(); await assertWritePath(file); await assertWritePath(staged);
  const source = await readSnapshot(staged, { rejectHardlinks: true });
  if (source.sha256 !== stageHash || source.mode !== mode) fail('recovery-required', 'Staged identity changed at replacement boundary');
  if (targetHash === null) {
    try { await fs.lstat(file); fail('recovery-required', 'Missing publication target appeared'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  } else {
    const target = await readSnapshot(file, { rejectHardlinks: true });
    if (target.sha256 !== targetHash || target.mode !== mode) fail('recovery-required', 'Publication preimage or mode changed at replacement boundary');
  }
  // POSIX rename is not a conditional hash-CAS. The external lease must exclude
  // every competing writer through this final pathname operation and readback.
  await io.rename(staged, file);
  await syncDirectory(path.dirname(file), io);
}
// io injection is trusted internal test code for native fault/observation fixtures;
// no CLI option or external authority is established by it.
export async function publishPair({ files, root, journalPath, operationId, proposalHash, preservationHash, recovery = null, assertHeld, io = fs }) {
  root = await canonicalPath(root);
  if (files.length !== 2 || new Set(files.map(f => f.path)).size !== 2) fail('input-shape', 'Exact distinct document pair required');
  const members = files.map(f => memberPath(path.relative(root, f.path).split(path.sep).join('/')));
  memberPath(path.relative(root, journalPath).split(path.sep).join('/'));
  const { stages, journalStage } = publicationPaths({ files, journalPath, operationId });
  if (new Set([...files.map(f => f.path), ...stages, journalPath, journalStage]).size !== 6) fail('unsafe-path', 'Publication paths alias');
  let journal = recovery ? structuredClone(validateJournal(recovery)) : {
    version: '1.0.0', operationId, proposalHash, preservationHash, state: 'pending',
    files: files.map((f, i) => ({ path: members[i], preimageHash: f.preimageHash, candidateHash: sha256(f.bytes), published: false, readbackHash: null }))
  };
  validateJournal(journal);
  if (journal.operationId !== operationId || journal.proposalHash !== proposalHash || journal.preservationHash !== preservationHash || journal.files.some((f, i) => f.path !== members[i] || f.preimageHash !== files[i].preimageHash || f.candidateHash !== sha256(files[i].bytes))) fail('recovery-required', 'Journal does not bind this exact proposal');
  const current = await Promise.all(files.map(f => readSnapshot(f.path, { rejectHardlinks: true })));
  if (recovery && current.some((f, i) => f.mode !== files[i].mode)) fail('recovery-required', 'Recovery document mode differs from proposal');
  const states = recovery ? classifyRecovery(journal, current.map(f => f.sha256)) : current.map((f, i) => {
    if (f.sha256 !== files[i].preimageHash || f.mode !== files[i].mode) fail('mutation-denied', 'Fresh document preimage or mode changed');
    return { state: 'preimage' };
  });
  let durableJournalHash = null;
  if (recovery) {
    const snapshot = await readSnapshot(journalPath, { rejectHardlinks: true });
    if (canonicalJSON(JSON.parse(snapshot.bytes.toString('utf8'))) !== canonicalJSON(recovery)) fail('recovery-required', 'Durable journal changed before recovery');
    durableJournalHash = snapshot.sha256;
  }
  let recoverJournalStage = Boolean(recovery);
  const persistJournal = async () => {
    const bytes = Buffer.from(canonicalJSON(validateJournal(journal)) + '\n');
    let prior = null;
    if (recoverJournalStage) {
      try { await fs.lstat(journalStage); prior = await readSnapshot(journalStage, { rejectHardlinks: true }); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      recoverJournalStage = false;
    }
    if (prior) {
      const staged = validateJournal(JSON.parse(prior.bytes.toString('utf8')));
      if (staged.operationId !== operationId || staged.proposalHash !== proposalHash || staged.preservationHash !== preservationHash || canonicalJSON(staged.files.map(f => ({ path: f.path, preimageHash: f.preimageHash, candidateHash: f.candidateHash }))) !== canonicalJSON(journal.files.map(f => ({ path: f.path, preimageHash: f.preimageHash, candidateHash: f.candidateHash })))) fail('recovery-required', 'Interrupted journal candidate contradicts proposal');
      await assertHeld(); await assertWritePath(journalStage);
      const handle = await io.open(journalStage, constants.O_WRONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat({ bigint: true }); const fresh = await readSnapshot(journalStage, { rejectHardlinks: true });
        const descriptorIdentity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
        if (!stat.isFile() || stat.nlink !== 1n || descriptorIdentity !== prior.identity || fresh.identity !== prior.identity) fail('recovery-required', 'Interrupted journal candidate changed');
        await handle.truncate(0); await handle.writeFile(bytes); await handle.chmod(0o600); await handle.sync();
      } finally { await handle.close(); }
      await syncDirectory(path.dirname(journalStage), io);
    } else await exclusiveFile(journalStage, bytes, 0o600, assertHeld, io);
    await replace(journalPath, journalStage, assertHeld, { targetHash: durableJournalHash, stageHash: sha256(bytes), mode: 0o600 }, io);
    const readback = await readSnapshot(journalPath, { rejectHardlinks: true });
    if (!readback.bytes.equals(bytes)) fail('recovery-required', 'Durable journal readback differs');
    durableJournalHash = readback.sha256;
  };
  // A normal invocation must never replace an existing operation journal.
  if (!recovery) {
    try { await fs.lstat(journalPath); fail('mutation-denied', 'Existing journal requires explicit recovery'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  try {
    for (let i = 0; i < files.length; i++) {
      if (states[i].state === 'candidate') continue;
      if (recovery) {
        try {
          const staged = await readSnapshot(stages[i], { rejectHardlinks: true });
          if (staged.sha256 !== sha256(files[i].bytes) || staged.mode !== files[i].mode) fail('recovery-required', 'Staged candidate contradicts proposal');
          continue;
        } catch (e) { if (e.code !== 'unreadable-input') throw e; }
      }
      await exclusiveFile(stages[i], files[i].bytes, files[i].mode, assertHeld, io);
    }
    // Durable intent exists before any document replacement. Recovery also records
    // already observed candidates; a prior pending marker is not assumed complete.
    journal.state = 'pending';
    for (let i = 0; i < files.length; i++) if (states[i].state === 'candidate') {
      // A visible candidate may come from a crash after rename but before parent
      // fsync. Sync its own descriptor and parent under fresh recovery authority,
      // then independently read it back before any published/completed marker.
      const durable = await syncRecoveredCandidate(files[i], journal.files[i].candidateHash, assertHeld, io);
      journal.files[i].published = true; journal.files[i].readbackHash = durable.sha256;
    }
    await persistJournal();
    for (let i = 0; i < files.length; i++) {
      if (states[i].state === 'candidate') continue;
      await assertHeld();
      const fresh = await readSnapshot(files[i].path, { rejectHardlinks: true });
      if (fresh.sha256 !== files[i].preimageHash || fresh.mode !== files[i].mode) fail('recovery-required', 'Concurrent document change; replacement refused');
      const staged = await readSnapshot(stages[i], { rejectHardlinks: true });
      if (staged.sha256 !== journal.files[i].candidateHash || staged.mode !== files[i].mode) fail('recovery-required', 'Candidate changed before replacement');
      await replace(files[i].path, stages[i], assertHeld, { targetHash: files[i].preimageHash, stageHash: journal.files[i].candidateHash, mode: files[i].mode }, io);
      const readback = await readSnapshot(files[i].path, { rejectHardlinks: true });
      if (readback.sha256 !== journal.files[i].candidateHash || readback.mode !== files[i].mode) fail('recovery-required', 'Candidate readback differs');
      journal.files[i].published = true; journal.files[i].readbackHash = readback.sha256;
      await persistJournal();
    }
    await assertHeld();
    const final = await Promise.all(files.map(f => readSnapshot(f.path, { rejectHardlinks: true })));
    if (final.some((f, i) => f.sha256 !== journal.files[i].candidateHash || f.mode !== files[i].mode)) fail('recovery-required', 'Final pair readback differs');
    journal.state = 'completed'; await persistJournal(); await assertHeld();
    return { journal, journalPath, files: final.map(({ path: p, sha256: h, length, mode }) => ({ path: p, sha256: h, length, mode })) };
  } catch {
    // Keep the last durable journal and staged candidates. Its pending state and
    // fresh file hashes support explicit recovery; no rollback, retry or fallback.
    fail('recovery-required', 'Publication stopped; retained journal and candidates require fresh recovery authorization');
  }
}
