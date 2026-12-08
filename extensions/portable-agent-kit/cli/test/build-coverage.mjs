// Deterministic traceability artifact, NOT an acceptance runner or plan-status writer.
import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { canonicalJSON, sha256, readSnapshot } from '../common/core.mjs';
import { validateSchema } from '../common/validation.mjs';
export function coveragePlanPath() {
  const file = process.env.AGENT_KIT_PLAN;
  if (!file || !path.isAbsolute(file)) throw Error('Set AGENT_KIT_PLAN to an explicit absolute consumer plan input');
  return file;
}
const outputPath = fileURLToPath(new URL('./plan-coverage.json', import.meta.url));
const schemaPath = fileURLToPath(new URL('../schemas/plan-coverage.schema.json', import.meta.url));
const common = '.ai/tools/test/common.test.mjs';
const integrated = '.ai/tools/test/integration.test.mjs';
const files = {
  occurrence: ['.ai/tools/groups/occurrence/actions.test.mjs','.ai/tools/groups/occurrence/cache.test.mjs','.ai/tools/groups/occurrence/review-regressions.test.mjs','.ai/tools/groups/occurrence/cleanup-provenance.test.mjs'],
  workspace: ['.ai/tools/groups/workspace/test/workspace.test.mjs','.ai/tools/groups/workspace/test/cache.test.mjs','.ai/tools/groups/workspace/test/extreme-cache.test.mjs'],
  runtime: ['.ai/tools/groups/runtime/runtime.test.mjs'],
  evidence: ['.ai/tools/groups/evidence/evidence.test.mjs','.ai/tools/groups/evidence/cleanup-provenance.test.mjs'],
  delivery: ['.ai/tools/groups/delivery/test/delivery.test.mjs','.ai/tools/groups/delivery/test/patch.test.mjs','.ai/tools/groups/delivery/test/ignored-preservation.test.mjs','.ai/tools/groups/delivery/test/mutation-cleanup.test.mjs'],
  bookkeeping: ['.ai/tools/groups/bookkeeping/actions.test.mjs','.ai/tools/groups/bookkeeping/publication.test.mjs','.ai/tools/groups/bookkeeping/delta.test.mjs','.ai/tools/groups/bookkeeping/review-regressions.test.mjs'],
  metrics: ['.ai/tools/groups/metrics/metrics.test.mjs']
};
// Manual assertion assessments. A named counterpart alone NEVER promotes coverage to full.
const full = new Map([
  ['opencli-local-contract','Pinned unchanged schema, actual Node executable, 7/23 command options/arity and exit contracts are exercised.'],
  ['workspace-create-success','Synthetic committed allowlist/manifest copy with unrelated preservation and trusted CLI children.'],
  ['workspace-verify-success','Synthetic exact workspace verification plus default read-only CLI and JSON/text children.'],
  ['workspace-diff-equal','Same workspace facts with timestamp-only changes produce zero differences and exit 0.'],
  ['workspace-diff-negative','Unsafe relative member is rejected before filesystem traversal, exit 2.'],
  ['delivery-check-success','Committed preimages despite dirty target, exact pair and absent sharedindex, no mutation.'],
  ['delivery-prepare-success','Isolated prepared content/tree and receipt, original HEAD/index/worktree preserved.'],
  ['delivery-commit-success','Synthetic actual expected-parent/exact-pair native CAS with raw index/unrelated-state preservation and no remote.'],
  ['delivery-verify-success','Synthetic committed pair verified independently of dirty target with null/unproven result axes and complete bounded ignored-member preservation.'],
  ['optional-sharedindex-and-dirty-preservation','Synthetic absent/present split/raw-index preservation plus complete bounded ignored inventory; byte/mode changes to unlisted nested ignored members are detected even with unchanged directory metadata. Bounds, omitted containers and legacy incomplete receipts fail closed.'],
  ['evidence-compare-code-success','Synthetic committed blobs/modes equal despite report/diff text and dirty-target differences.'],
  ['evidence-compare-code-negative','Synthetic committed byte/mode differences return 1; prose cannot establish equality.'],
  ['metrics-extract-optional-usage-unknown','Valid synthetic entry without usage returns 0 with null usage/cost and missing count.'],
  ['metrics-summarize-success','Synthetic overlapping intervals union to 15000ms, duplicate identity counted once, costs remain null.'],
  ['metrics-summarize-negative','Conflicting synthetic stable event identity returns 1 without trusted aggregate.'],
  ['metrics-compare-equal','Synthetic known equality/coverage returns 0 and optional provider cost stays null.'],
  ['metrics-compare-negative','Supported-format incompatible required definitions return 1 with no invented deltas.']
]);
const shared = {
  'opencli-local-contract': [[common,'actual Node executable exports']],
  'opencli-schema-tamper': [[common,'pinned schema alteration']],
  'json-text-parity': [[common,'group API preserves'],[files.workspace[0],'real CLI JSON/text parity'],[files.evidence[0],'json-text-parity']],
  'output-bound-and-secret-redaction': [[common,'redaction precedes bounded'],[files.delivery[0],'output-bound-and-secret-redaction']],
  'usage-and-missing-input': [[common,'strict usage rejects'],[integrated,'all seven real modules'],[files.workspace[0],'usage-and-missing-input'],[files.evidence[0],'usage-and-missing-input']],
  'all-mutation-guards': [[common,'mutation forms deny'],[integrated,'all seven real modules'],...Object.values(files).flat().map(p => [p,'all-mutation-guards'])],
  'stdout-readonly-default': [[files.runtime[0],'stdout-readonly-default'],[files.metrics[0],'stdout-readonly-default'],[files.bookkeeping[0],'propose']],
  'traversal-links-and-root-races': [[common,'symlinks loops hardlinks'],...['workspace','delivery','evidence'].flatMap(g => files[g].map(p => [p,'traversal-links-and-root-races']))],
  'optional-sharedindex-and-dirty-preservation': [[files.delivery[0],'optional-sharedindex-and-dirty-preservation']],
  'no-offset-fuzz-or-reset': [[files.delivery[0],'no-offset-fuzz-or-reset'],[files.delivery[1],'patch']],
  'fresh-head-race': [[files.delivery[0],'fresh-head-race'],[files.workspace[1],'cache-poison-and-live-guard']],
  'cache-hit-and-input-invalidation': [[common,'immutable cache integrity'],[files.occurrence[1],'cache'],[files.workspace[1],'cache'],[files.evidence[0],'cache-hit-and-input-invalidation']],
  'cache-poison-and-live-guard': [[common,'immutable cache integrity'],[files.occurrence[1],'cache'],[files.workspace[1],'cache'],[files.evidence[0],'cache-poison-and-live-guard']],
  'first-proxy-restriction': [[common,'first restriction stops'],[files.evidence[0],'first-proxy-restriction']],
  'nonrestriction-and-out-of-scope': [[common,'first restriction stops'],[files.evidence[0],'nonrestriction-and-out-of-scope']],
  'explicit-sensitive-inclusion': [[files.evidence[0],'explicit-sensitive-inclusion']],
  'opaque-semantic-ref': [[common,'opaque semantic refs'],[files.evidence[0],'opaque-semantic-ref']],
  'opaque-reference-metadata': [[files.evidence[0],'opaque-reference-metadata']],
  'weak-versus-rebuild-attestation': [[files.runtime[0],'weak-versus-rebuild-attestation']],
  'strong-attestation-proof-unavailable': [[files.runtime[0],'strong-attestation-proof-unavailable']],
  'qualification-not-complete': [[files.evidence[0],'qualification-not-complete'],[common,'common manifest shape']],
  'crash-before-and-between-renames': [[files.bookkeeping[1],'crash-before-and-between-renames']],
  'authorized-recovery-readback': [[files.bookkeeping[0],'authorized-recovery-readback']],
  'recovery-contradictory-journal': [[files.bookkeeping[1],'recovery-contradictory-journal']],
  'idempotency-and-supplemental-history': [[files.bookkeeping[0],'idempotency-and-supplemental-history']],
  'idempotency-conflicting-operation': [[files.bookkeeping[0],'idempotency-conflicting-operation']],
  'pointer-and-baseline-preservation': [[files.bookkeeping[0],'pointer-and-baseline-preservation']],
  'parallel-and-codemode-accounting': [[files.metrics[0],'parallel-and-codemode-accounting']],
  'no-ten-commit-price-or-causal-inference': [[files.metrics[0],'no-ten-commit-price-or-causal-inference']]
};
// Explicit post-review regression traceability. These mappings add evidence, not
// acceptance or automatic full coverage. Ancestry DTO stays group-owned.
const regressions = [
  { ids:['crash-before-and-between-renames','authorized-recovery-readback','recovery-contradictory-journal','bookkeeping-apply-negative'], evidence:[[files.bookkeeping[3],'review-1']], basis:'Review #1: post-native-rename/pre-fsync faults with separate parents; visible candidate descriptor/parent fsync and readback are required before completed recovery, and sync/authority failures refuse completion.' },
  { ids:['delivery-commit-success','delivery-commit-negative','bookkeeping-apply-success','bookkeeping-apply-negative','idempotency-and-supplemental-history','all-mutation-guards','cache-poison-and-live-guard'], evidence:[[files.delivery[3],'failed'],[files.bookkeeping[3],'review-2'],['.ai/tools/test/mutation-cleanup.test.mjs','review #2 shared'],[integrated,'actual delivery and bookkeeping release failures']], basis:'Review #2: successful actual CAS/bookkeeping callbacks retain known completed/readback facts on failed release, primary diagnostics survive and release/publication are not retried; independent cache wrapping and JSON/text/bounded output are exercised.' },
  { ids:['occurrence-resolve-success','occurrence-resolve-negative'], evidence:[[files.occurrence[2],'review-3']], basis:'Review #3 occurrence: hostile Git overrides/replacement objects cannot change pinned committed proof; missing promisor blob leaves object inventory and FETCH_HEAD unchanged.' },
  { ids:['evidence-compare-code-success','evidence-compare-code-negative','evidence-pack-negative'], evidence:[[files.evidence[0],'review #3']], basis:'Review #3 evidence: inherited Git environment/global config/replacements and missing promisor transport are isolated; no remote helper or lazy-fetch object write is accepted.' },
  { ids:['bookkeeping-validate-success','bookkeeping-validate-negative','pointer-and-baseline-preservation'], evidence:[[files.bookkeeping[3],'review-4']], basis:'Review #4: independent keyword/schema/constraint identity distinguishes new failures at an existing pointer, including immutable cache hits; private constraint identities are not exposed in the provider DTO.' },
  { ids:['metrics-extract-negative','parallel-and-codemode-accounting'], evidence:[[files.metrics[0],'review #5']], basis:'Review #5: native-shaped copied ancestry is a specific interpretation limitation without proof; trusted hash-bound origin mappings preserve parent/child deduplication and reject wrong child/origin bindings. Authentic ancestry authority remains gated.' },
  { ids:['delivery-check-success','delivery-check-negative','delivery-prepare-success','delivery-prepare-negative','delivery-commit-success','delivery-verify-success','delivery-verify-negative','optional-sharedindex-and-dirty-preservation'], evidence:[[files.delivery[2],'ignored']], basis:'Review #6: complete bounded ignored-member hashes/lengths/modes detect nested changes with unchanged parent metadata; limits, Git-omitted containers and legacy partial receipts fail closed rather than accepting incomplete preservation.' },
  { ids:['cache-hit-and-input-invalidation','cache-poison-and-live-guard','bookkeeping-validate-success'], evidence:[[files.occurrence[2],'review-7'],[files.bookkeeping[3],'review-7'],[files.evidence[0],'review #7']], basis:'Review #7: oversized regular records remain unchanged explicit misses with fresh source validation; unsafe symlink/hardlink aliases continue to deny.' },
  { ids:['all-mutation-guards','bookkeeping-propose-success','bookkeeping-apply-success','bookkeeping-apply-negative','authorized-recovery-readback','idempotency-and-supplemental-history','evidence-pack-success','runtime-attest-success','metrics-extract-success'], evidence:[[files.occurrence[3],'review-2-residual-1'],[files.evidence[1],'second review #1']], basis:'Second-review residual #1: provider-branded errors, cloned/substituted DTOs and old/foreign invocation replays cannot fabricate receipts. Only a successfully completed local callback and exact immutable result identity bound to the current invocation establishes genuine cleanup facts; primary diagnostics and no-retry behavior remain intact.' },
  { ids:['cache-hit-and-input-invalidation','cache-poison-and-live-guard','all-mutation-guards','occurrence-resolve-success','bookkeeping-propose-success','bookkeeping-validate-success','bookkeeping-apply-success','bookkeeping-verify-success'], evidence:[[files.occurrence[3],'review-2-residual-2']], basis:'Second-review residual #2: occurrence and all bookkeeping cache callers return verified persistence DTOs inside the callback; failed release retains cache-only facts with exit 2. Incomplete callbacks never certify persistence, nested cache completion does not establish document completion, primary plus secondary diagnostics survive, and native CLI children exercise redacted/bounded receipts without retries.' },
  { ids:['cache-poison-and-live-guard','cache-hit-and-input-invalidation','traversal-links-and-root-races'], evidence:[[files.workspace[2],'257 MiB'],[files.workspace[2],'identity change'],[files.workspace[2],'oversized cache']], basis:'Second-review residual #3: sparse 257 MiB regular workspace/delivery cache records are retained metadata-only oversized misses without content reads/hashing; no SHA-256 is invented. Full source/schema/patch validation still runs, exact dev/ino/size/mode/mtime/ctime changes or read-bound transitions refuse persistence, and unsafe aliases/non-regular paths remain denied. No cap is raised.' }
];
const gated = new Map([
  ['real-source-projection-isolation','No owner-approved frozen authentic occurrence/source fixture was constructed. Disposable synthetic isolation exists but does not execute the described authentic case.'],
  ['no-extra-artifacts-or-test-code-now','Historical plan-authoring-only absence-of-tools assertion; implementation is now explicitly authorized. Not reinterpreted as CLI acceptance.'],
  ['canonical-build-repeat-and-check','Historical plan-bundle two-build/check transaction is not rerun by CLI integration; prior plan evidence is not a new result.'],
  ['stale-companion-detection','No isolated plan-companion/builder fault fixture is executed by this CLI integration.']
]);
export async function buildCoverage({ planPath = coveragePlanPath() } = {}) {
  const { bytes } = await readSnapshot(planPath); const plan = JSON.parse(bytes);
  if (plan['test-cases'].length !== 84 || plan['test-cases'].some((t,i) => t.sequence !== i+1 || t.status !== null) || plan.scope.some(s => s.status !== null)) throw Error('Unexpected approved plan identity/status layout');
  const entries = plan['test-cases'].map(t => {
    const group = Object.keys(files).find(g => t.id.startsWith(g+'-'));
    const matches = regressions.filter(r => r.ids.includes(t.id));
    const pairs = [...(shared[t.id] ?? (group ? files[group].map(p => [p,t.id]) : [])), ...matches.flatMap(r => r.evidence),
      ...(t.id === 'runtime-check-success' || t.id === 'runtime-locate-success' || t.id === 'runtime-attest-success' ? [[files.runtime[0],'native read-only pinned source inspection']] : []),
      ...(t.id === 'metrics-extract-success' ? [[files.metrics[0],'bounded actual saved-Pi source inspection']] : [])];
    const coverage = gated.has(t.id) ? 'gated' : full.has(t.id) ? 'full' : 'partial';
    const gaps = coverage === 'full' ? [] : gated.has(t.id) ? [gated.get(t.id)] : [
      ...(t['initial-state']['fixture-kind'] !== 'synthetic' ? ['Executed counterparts are synthetic; the exact approved hash-pinned authentic/mixed frozen projection and snapshot-selection gate were not qualified.'] : []),
      ...(group ? ['Named action counterparts exist; this matrix does not assert every described negative variant/preservation assertion was run as the exact approved fixture.'] : ['Focused components exist; the exact described combined cross-group fixture/assertion set is not fully exercised.'])
    ];
    if (t.id === 'output-bound-and-secret-redaction') gaps.push('The 85 MiB delivery stream test succeeds; the plan specifically requests workspace verify exit 1 with its own bounded mismatch fixture.');
    if (t.id === 'qualification-not-complete') gaps.push('Four-group resolve/list/evidence/metrics/bookkeeping combined null/qualification fixture remains incomplete.');
    if (t.id === 'weak-versus-rebuild-attestation') gaps.push('Independent provider is simulated; no authentic build authority is available.');
    if (t.id.includes('proxy-restriction') || t.id === 'nonrestriction-and-out-of-scope') gaps.push('Offline boundary only; actual harness receipt/scheduling integration is outside CLI scope.');
    return { id:t.id, sequence:t.sequence, name:t.name, coverage, acceptance:null, fixtureKind:t['initial-state']['fixture-kind'], expectedExit:t['expected-output']['exit-code'], basis:[full.get(t.id) ?? (gated.get(t.id) ?? 'Focused executable counterparts, not complete approved-case qualification.'), ...matches.map(r => r.basis)].join(' '), evidence:coverage === 'gated' ? [] : pairs.map(([path,selector]) => ({path,selector,kind:'test-name-component'})), gaps };
  });
  // Drop inapplicable file/selector pairs, but never derive a coverage verdict from a label.
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const entry of entries) {
    const checked = [];
    // Matrix locators retain their approved historical spelling; executable
    // counterparts come from this package, never a guessed consumer checkout.
    for (const evidence of entry.evidence) {
      if (!evidence.path.startsWith('.ai/tools/')) throw Error('Unsupported evidence locator');
      if ((await fs.readFile(path.join(root, evidence.path.slice('.ai/tools/'.length)),'utf8')).includes(evidence.selector) && !checked.some(e => e.path === evidence.path && e.selector === evidence.selector)) checked.push(evidence);
    }
    entry.evidence = checked;
    if (entry.coverage !== 'gated' && !checked.length) throw Error(`Missing executable evidence for ${entry.id}`);
  }
  return { version:'1.0.0', plan:'.ai/plans/agent-cli-tools/plan.json', planSha256:sha256(bytes), policy:'Coverage is manual assertion traceability, not test execution or approval. full is offline case coverage only; partial retains gaps; gated was not executed. All acceptance and plan statuses remain null.', runPolicy:'All mutations are disposable synthetic fixtures only. The two existing bounded read-only native capture/saved-session inspection cases are permitted, with no payload output or source mutation. Read-only inspection is not approved authentic fixture selection; no live Git/bookkeeping/cache/session publication.', counts:{full:entries.filter(e=>e.coverage==='full').length,partial:entries.filter(e=>e.coverage==='partial').length,gated:entries.filter(e=>e.coverage==='gated').length,total:entries.length}, entries };
}
if (process.argv[1] && await fs.realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--check')) throw Error('Use no option to render or --check to verify');
  const matrix = await buildCoverage(); const check = await validateSchema(matrix,schemaPath); if (!check.valid) throw Error(canonicalJSON(check.diagnostics));
  const text = JSON.stringify(matrix,null,2)+'\n';
  if (process.argv[2] === '--check') { if (await fs.readFile(outputPath,'utf8') !== text) throw Error('Coverage matrix stale'); console.log(canonicalJSON(matrix.counts)); }
  else {
    // Explicit regeneration of this owned derived artifact only; refuse aliases.
    const stat = await fs.lstat(outputPath).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('Unsafe coverage output');
    await fs.writeFile(outputPath,text,{flag:stat ? 'w' : 'wx'});
  }
}
