# Delivery actions

All four actions export the shared API `1.0.0` and return `{version,group,action,outcome,diagnostics,provenance,data}`. `check`/`verify` are ordinary read-only functionality. `prepare`/`commit` use real local Git algorithms behind external authorization, not simulated success or a delegation-only stub. There is no production authority or Git-policy provider; real mutations fail closed until responsible host integration.

## Supported new tooling DTOs

Task uses `../workspace/schema.json`; delivery requires **exactly two distinct existing committed regular paths**. Source base is a full Git object id, never dirty target bytes or an implicit revision. `schema.json` validates the candidate/prepared/delivery data; the shared manifest schema validates the wrapper. These are new tooling contracts, not an authoritative source-domain schema or approval document.

A candidate is the shared `kind: "candidate"` manifest. `data` is `{base, files}`; each of exactly two files is:

```json
{
  "path":"a.txt",
  "preimage":{"blob":"<Git id>","sha256":"<SHA-256>","length":8,"mode":"100644"},
  "postimage":{"blob":"<Git id>","sha256":"<SHA-256>","length":8,"mode":"100755"},
  "contentBase64":"<canonical Base64 of exact reviewed candidate>",
  "patch":"--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n"
}
```

Candidate wrapper artifacts must match exact postimage path/blob/hash/length/mode. Base, task allowlist and candidate pair must agree. Source/result axes are preserved, never promoted.

Patch support is exact UTF-8 unified hunks with explicit safe per-file headers, old/new coordinates, complete counts, context/deletion byte equality, and optional standard no-newline markers. It reconstructs content at the declared position, **never searches** for matching context. Different context serialization/hunk descriptions can succeed only when reconstructed bytes and resulting tree are identical. Binary patches, file additions/deletions, renames, unsupported modes, offsets, fuzz, three-way application and retries are refused. No `git apply` heuristic is used.

## Algorithms

- `check --task --repo --base --candidate`: fresh committed HEAD/base and exact preimage/postimage/patch checks, then preservation fingerprint. No temporary index/object/report/cache writes by default; opted-in isolated cache persistence is separately guarded. Completed valid-shape scope/base/content/patch mismatch is exit 1; unreadable/unsupported input is exit 2.
- `prepare ... --output-root --allow-write --approval`: existing empty isolated root outside repo/inputs. Rechecks current inputs and preservation under authority. Persists exact `task.json`, `candidate.json`, `content/<approved-path>`, a separate bare `store/`, isolated `index`, and `prepared.json`. Native read-tree/hash-object/update-index/write-tree operate **only in this output store/index**, using the source object directory as read-only alternates. Candidate files are fsynced/read back. Original object directory, raw index/sharedindex, refs and worktree remain untouched. This is not globally atomic multi-file publication; failed output is retained, not cleaned up or retried.
- `commit --manifest --repo --message --allow-write --approval`: immutable prepared input/artifact checks, fresh HEAD/symbolic branch/preimages/preservation, continuously held authority, concrete external Git policy. Verifies exact isolated tree path delta and blobs/modes; creates a native commit object with exact sole parent and policy identities in the isolated store. Constructs/validates the complete shared expected-old-HEAD request before CAS. Imports only necessary new objects into the approved repository object database; one native `git update-ref --no-deref <exact-branch> <new> <expected-old>` is the CAS. No staging, checkout, reset, push, other ref update, or worktree replacement. Existing lock files are not removed. Readback verifies direct ref, symbolic HEAD branch, parent/tree/exact pair/blob/mode and declared preservation while authority remains held.
- `verify --manifest --repo`: verifies receipt's committed object and exact path delta, direct branch identity, reviewed candidate/task hash and preimages, committed postimages/modes and declared unrelated preservation. It does not use dirty target bytes as delivery proof, repair files, require mutation authority, or infer Product/source acceptance.

Preparation/commit failure is exit 2. A callback/provider exception after publication returns **exit 2 with actual `published` and independent `verified` facts**; an already-published verified commit is not hidden. Successful guarded callbacks now return their complete envelope after final readback. On shared `MutationCleanupError`, the owned wrapper retains only the exact completed callback result, including committed parent/tree/blob and preservation/readback facts, adds the fixed `coordination-release-failed` diagnostic and returns denied/exit 2. Primary body diagnostics survive combined body/release failure through `mutationCleanupDiagnostic(error)`. A provider-created cleanup payload cannot substitute for the actual callback return. This also applies through optional cache wrapping. No automatic retry/rollback/reconciliation write occurs.

## Approved provider binding

Uses the owner-approved shared callback and cleanup-error contracts. Existing `CAPABILITIES` method names/version are unchanged; actual host authentication and coordination remain external gates.

`gitPublication.validatePolicy({repo, request})` must authentically establish and return exactly:

```js
{
  version: '1.0.0', ref: 'refs/heads/<approved-current-branch>',
  author: {name, email, date: '<epoch> <offset>'},
  committer: {name, email, date: '<epoch> <offset>'},
  hooks: 'none', signing: 'none', objectWrites: true,
  refUpdate: 'expected-old-head', worktreeWrites: false
}
```

Identity/date are explicit policy inputs, never inferred from repository defaults. **Only this no-hooks/no-signing policy is supported.** Policies requiring signing or ordinary/ref hooks are refused, not silently weakened. Native `commit-tree` does not run or emulate ordinary commit hooks. Explicit `hooks: 'none'` permits native `core.hooksPath=/dev/null` for the ref update, including reference-transaction hooks. No equivalent-hook/signature claim is made.

`gitPublication.compareAndSwap({repo, request, lease, publish})` receives the exact shared `validateCommitRequest` DTO and the still-held authorization lease. Its callback signature is:

```js
publish: () => Promise<{
  ref: string, expectedOldHead: string, newCommit: string, published: true
}>
```

The trusted provider must invoke **once**, await it, and return that exact proof object. Local callback checks fresh authority/current HEAD/direct branch and preservation; imports objects and performs the actual atomic native CAS. Missing invocation, extra invocation, altered proof, or provider failure is denied. Callback closes when provider returns; an already-running callback is settled before reconciliation/releasing authority, preventing detached publication from outliving coordination. A second callback never attempts another CAS.

`gitPublication.reconcile({repo, request})` must be **read-only**. The group independently reconciles actual ref/parent/tree/blobs/preservation even when the CAS call reports failure. It never relies on provider claims alone. Authority stays held through actual readback and reconciliation; missing/lost authority prevents a success claim. Object import may leave unreachable approved objects after a failed CAS; no destructive cleanup is attempted.

The authorization publication request coordinates both repository root and prepared root and binds complete input hashes/base. Real authentication/exclusive-writer enforcement and honest provider implementation are external trust roots, not established by format strings or JSON.

## Boundaries

Raw index/sharedindex absence/presence/hash/length/modes are preserved. Unrelated tracked dirty streams retain full SHA-256/length under 256 MiB per-stream/file limits. Nested untracked files use bounded Git member lists. Ignored preservation is now complete **or unavailable**, not a directory-metadata approximation: at most 1000 members, 1 MiB inventory output and 64 MiB total ignored content. Inventory/count/size/container checks happen before ignored hashing; every admitted ignored file contributes full hash, length and mode, and membership/identities are read back. No exhaustive dependency-tree hashing fallback exists.

`preservation-incomplete`/exit 2 is returned when bounds prevent complete capture, Git omits descendants, or the receipt contains the earlier partial ignored proof. Such cases cannot return success/verified preservation. Large real ignored environments may therefore fail closed with explicit limits; bounded synthetic repositories remain usable. Previous partial receipts require fresh isolated preparation. A nested ignored file's in-place byte/mode change is detected even when directory metadata is unchanged. Nested submodules, external filters/grafts and unsafe source/control paths also fail closed; lazy fetching stays disabled.

`--cache-root <existing-isolated-directory> --allow-write --approval <locator>` is implemented for all four actions through `../workspace/cache.mjs`; see the complete cache contract in `../workspace/README.md`. It reuses shared immutable-key/record/integrity APIs and persists only immutable schema findings under its own operation/path/base/hash-bound `withMutation` lease. All committed preimage, candidate equality, patch, HEAD/index/ref, authority and readback checks still run; none are cached. Corrupt/incompatible entries produce explicit misses and are never overwritten. Regular records above the 1 MiB cache bound, including sparse records above 256 MiB, become metadata-only oversized misses: no content read/hash, no raised cap. Path/regular-file/alias safety still applies; dev/ino/size/full-mode/mtime/ctime identity is retained and checked under coordination, not misrepresented as a content hash. Fresh schema/source/patch/Git checks continue. Cache roots cannot overlap the repository, reviewed inputs, tool code, prepared content or declared outputs.

Cache and domain publication have independent guards/leases. Missing/revoked cache authority fails closed, even on hits; it never authorizes Git publication. If optional cache fails after a commit actually happened, the denied envelope retains `published` and `verified` domain facts. Records are bounded, exclusively created/fsynced/read back, and the cache lease stays held through the domain action and cache readback. The actual external trust/coordination and supported Git-policy gates remain; cache integration is no longer an unavailable stub.

## Checks and plan mapping

```sh
node --test .ai/tools/groups/delivery/test/delivery.test.mjs .ai/tools/groups/delivery/test/patch.test.mjs .ai/tools/groups/delivery/test/ignored-preservation.test.mjs .ai/tools/groups/delivery/test/mutation-cleanup.test.mjs
node --test .ai/tools/groups/workspace/test/workspace.test.mjs .ai/tools/groups/workspace/test/cache.test.mjs .ai/tools/groups/workspace/test/extreme-cache.test.mjs .ai/tools/groups/delivery/test/delivery.test.mjs .ai/tools/groups/delivery/test/patch.test.mjs .ai/tools/groups/delivery/test/ignored-preservation.test.mjs .ai/tools/groups/delivery/test/mutation-cleanup.test.mjs
```

Test IDs exactly map to `delivery-check-success/negative`, `delivery-prepare-success/negative`, `delivery-commit-success/negative`, `delivery-verify-success/negative`, `optional-sharedindex-and-dirty-preservation`, `no-offset-fuzz-or-reset`, and `fresh-head-race`. Component tests cover `all-mutation-guards`, `traversal-links-and-root-races`, and the streaming/redaction portion of `output-bound-and-secret-redaction` (delivery check succeeds; the plan's distinct workspace mismatch invocation is not claimed).

Review regressions in `test/ignored-preservation.test.mjs` cover complete/empty ignored inventories, nested ignored in-place byte/mode changes with unchanged directory metadata, member/aggregate-byte limits, Git-omitted repository descendants, and refusal of legacy partial receipts. These extend `optional-sharedindex-and-dirty-preservation` with the concrete review #6 cases. `test/mutation-cleanup.test.mjs` covers successful CAS/failed release, complete denied receipts, primary/secondary diagnostics, independent domain/cache release failures, bounded JSON/text output and rejection of substituted provider payloads for review #2.

The cache tests in `../workspace/test/cache.test.mjs` cover both groups, mapping the cache/guard/race plan components and adding actual cache use for all seven actions, stale-HEAD refusal despite cache hits, independent lease enforcement, post-commit cache failure reporting, and real CLI children. They do not cache or infer commit authority. `../workspace/test/extreme-cache.test.mjs` covers both groups' sparse 257 MiB retained misses, source/schema revalidation, guarded metadata identity changes and unsafe alias/non-regular refusals for second-review residual #3. Metadata-only records are not content-verified cache hits.

Additions cover provider double/no invocation and post-publication throw, concurrent branch movement, switched symbolic HEAD, unsupported hooks/signing/ref policy, prepared tampering, explicit native hook suppression, external-filter refusal, canonical tree equality under different exact patch serialization, and all four actions in real child processes through the **test-only** trusted host. Ordinary CLI children also verify read-only operation without authority. Only disposable synthetic repositories are mutated; no production commits, source snapshots, profiles, stacks, live bookkeeping, installs, network, push or harness calls occur. Tests do not complete cross-group cases or all 84 planned tests.
