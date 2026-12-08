# Workspace actions

Exports `apiVersion = '1.0.0'` and `execute({action, options, context})` with the exact shared envelope. No import-time writes. `create`, `verify`, and `diff` are implemented. The production CLI has no authorization provider: creation fails closed until a responsible host supplies authenticated operation-bound authority and exclusive coordination.

## Supported tooling contracts

These are **new agent-kit DTOs**, not invented versions of the repository catalog/extraction/runtime formats. `schema.json` defines the task input:

```json
{"version":"1.0.0","operationId":"approved-operation","base":"<full committed object id>","paths":["a.txt","nested/b.txt"],"preservationPaths":["ignored/explicit-artifact.txt"]}
```

Workspace input/output is the shared `kind: "workspace"` manifest. Every artifact has a safe unique `path`, Git `blob`, SHA-256, length, `100644`/`100755` mode, role, and `sourceIdentity` equal to `<base>:<path>`. Its corresponding source has `kind: "committed"`, the same commit/identity/hash. `data` has:

- `root`: explicit existing workspace directory.
- `repo`: canonical source repository root (ordinary `.git` directory; linked worktrees unsupported).
- `base`: full committed object id.
- `dependencies`: explicit file projections `{path, sourcePath, sha256, length, mode}` from already-present local regular files. No dependency discovery, installation, symlinks, or package execution.
- `excludedState`: explicit metadata describing excluded shared state; not approval or acceptance proof.
- `taskHash`: complete task-input SHA-256.
- Optional `createdAt`: ignored by normalized comparison, not a compared fact.

Each dependency is copied, never linked. No interpretation of occurrence/catalog fields occurs here. The observed catalog has an actual schema; the extraction has observed data but no established generic workspace schema. Historical hash/snapshot reconciliation and authentic fixture selection remain external gates.

## Behavior

- `create --task --manifest --source-root --output-root --allow-write --approval`: requires an existing empty isolated output root, exact task/base/allowlist and committed bytes/modes. Reads all declared content/dependencies before copying. Authenticates/acquires authority through the shared guard, rechecks authority, source HEAD and immutable inputs, then writes only declared files plus `manifest.json`; reads them back while coordinated. It does not register a worktree, stage an index, alter source files, or install anything. Failed publication is not retried/cleaned up; partial output is not represented as success.
- `verify --manifest [--source-root]`: validates complete allowlist, aliases/confinement, actual bytes/length/modes, committed source blob/modes, and dependency identities. Reports missing/stale/extra files and directories; no repairs/cache/artifact by default. Missing/unreadable required input is exit 2; completed file/source mismatch is exit 1.
- `diff --left --right`: fully validates both workspaces, compares normalized path/hash/length/mode/blob/source provenance plus dependencies/excluded-state/base. Root location and `createdAt` do not create compared deltas. Equality is exit 0; differences or completed validation mismatches are exit 1; unsafe/unsupported input is exit 2.

Source/artifact reads are bounded; complete hashes and lengths are retained in provenance. Output formatting/bounding/redaction is the shared CLI renderer. Only regular `100644`/`100755` committed files are supported. Source repositories with external filters/grafts or nested Git submodules are refused rather than executing external commands or inventing preservation proof. Lazy fetching and replace-object interpretation are disabled.

## Shared preservation helper

`git.mjs` is owned here and reused by delivery. Raw index and present `sharedindex.*` files are streamed with descriptor/live identity checks; absence is explicit, not failure. The complete unrelated tracked diff is streamed through SHA-256 with a **256 MiB per-stream/file cap**. Git's bounded individual untracked member list covers nested untracked files.

Ignored preservation now requires a **complete bounded Git ignored-member inventory** (`ls-files --others --ignored --exclude-standard -z`, without directory coalescing). Fixed limits are **1000 members, 1 MiB inventory output and 64 MiB aggregate ignored content**. The Git child is stopped when inventory byte/member limits are exceeded. File count, regular-file/alias constraints and aggregate sizes are inspected before any ignored file is hashed, avoiding dependency-tree mass hashing. Within those limits, every ignored member's full hash, length and mode is included, even when absent from `preservationPaths`. Inventory and file identities are checked again after hashing.

If limits are exceeded, Git omits a container's descendants, a member changes during capture, or an older receipt lacks this complete proof, the action fails closed with `preservation-incomplete`/exit 2. It never reports successful verified preservation for omitted descendants. Empty inventories remain usable; large real ignored environments may be unavailable with the explicit limits reported. No filesystem-tree hashing fallback, reset, stash, clean, retry, lock cleanup or automatic migration exists. Prior partial-preservation receipts require fresh isolated preparation.

## Mutation cleanup receipts

`mutation-result.mjs` wraps the actual shared `withMutation` API. Successful publication callbacks return their complete group envelope only after readback. If shared `MutationCleanupError` reports release failure, the wrapper accepts `completedResult` only when it is the exact return captured from that callback, retains all publication/readback facts and primary diagnostics, adds the fixed coordination diagnostic, and returns denied/exit 2. A provider-thrown payload cannot replace the known callback result. Combined body/release failures retain the primary error and append the safe `mutationCleanupDiagnostic(error)` diagnostic. Cache and domain scopes preserve these facts independently; no release/publication retry or cleanup occurs.

## Optional immutable validation cache

`--cache-root <existing-isolated-directory> --allow-write --approval <locator>` is implemented for all three workspace actions and all four delivery actions. `cache.mjs` reuses shared `immutableKey`, `cacheRecord`, and `inspectCache`. No cache exists by default, and even an existing hit requires fresh external authority for the opted-in cache scope.

Only immutable **schema validation findings** (`valid`, content-validation diagnostics) are reused. Keys include the complete input snapshot hash, normalized validated-value hash, actual schema bytes, installed Ajv2020/ajv-formats identities and versions, Node version, configuration/version and validation-implementation hashes. Ordinary group callers use the fixed common/task/delivery tooling schemas; there is no CLI schema/plugin loading capability. A changed input/schema/validator/configuration/format cannot be accepted as the old key.

Records are named `<immutableKey>.json`, bounded to 1 MiB, exclusively created with mode 0600, fsynced and read back while coordinated. Existing integrity/shape/version failures are explicit misses: validation runs, the existing bytes remain untouched, and no repair/overwrite is attempted. Every regular record above 1 MiB—including records above the separate 256 MiB preservation-stream cap—is a retained `cache-miss-oversized` **without reading or hashing its contents**. Canonical path, regular-file and hardlink/symlink safety checks still precede classification. Oversized provenance is explicitly `identityKind: metadata`, `contentHash: not-read`, with exact decimal size and dev/ino/size/full-mode/mtime/ctime identity; no SHA-256 content proof is claimed. Coordination binds and rechecks that metadata identity, and rejects changed identities or a transition across the read bound. Fresh schema/source validation always runs. No limit is increased; no eviction, retry, overwrite or hashing workaround exists.

The cache operation uses `withMutation` with purpose `cache`, operation `<group>.<action>.cache`, canonical cache root, complete input/support hashes and an explicit immutable input base. When inputs declare one common base it is used literally; otherwise the cache request's base is `immutable:<digest-of-input-hashes>`, not a live Git HEAD. Roots may not overlap source files, source repositories, dependencies, tool code or declared outputs. Source/schema/root identities and existing entry hashes are checked again before publication; new files use exclusive creation and final readback. Cache reads and writes occur under the lease.

For mutating actions, the cache lease encloses the action and cache readback; the existing domain guard separately authenticates and coordinates its own disjoint publication paths. Trusted providers must track these leases independently and authorize both exact requests. Cache approval cannot authorize domain publication, and domain approval cannot authorize cache writes. Cache persistence follows a successful/completed-mismatch domain result, not a denied/failed action. If optional cache publication/coordination fails after an actual domain publication, exit 2 retains the domain's existing publication facts instead of pretending it never occurred.

**Live workspace bytes/modes/dependency/source checks and all Git HEAD/preimage/index/ref/approval/readback checks always run.** A cache hit never caches those facts, authorizes a mutation, promotes result axes, or establishes authentic snapshot selection. JSON integrity is not human approval or authenticated cache provenance; the responsible host must establish the authority and storage trust boundary. Default external providers are still absent and fail closed. `data.cache` and cache diagnostics report actual per-key hits, misses and new persistence without exposing payload bytes. Complete source/support and in-bound cache-record hashes/lengths are retained in provenance, including corrupt in-bound records; successful new-record readbacks are reported there too. Oversized cache records retain only the explicitly labelled metadata identity, never an invented content hash.

## Checks and plan mapping

```sh
node --test .ai/tools/groups/workspace/test/workspace.test.mjs .ai/tools/groups/workspace/test/cache.test.mjs .ai/tools/groups/workspace/test/extreme-cache.test.mjs
```

Disposable synthetic real-Git fixtures only; fixture roots are canonical OS temporary directories. Trusted providers live in test code only. Tests cover the exact plan IDs `workspace-create-success`, `workspace-create-negative`, `workspace-verify-success`, `workspace-verify-negative`, `workspace-diff-success`, `workspace-diff-equal`, `workspace-diff-negative`; workspace components of `all-mutation-guards`, `traversal-links-and-root-races`, and `usage-and-missing-input`. Additional tests cover real CLI child JSON/text behavior, all three actions through a trusted test host, and 85 MiB streaming/256 MiB refusal.

`test/cache.test.mjs` maps to the workspace/delivery components of `cache-hit-and-input-invalidation`, `cache-poison-and-live-guard`, `all-mutation-guards`, and `traversal-links-and-root-races`. It covers actual cache persistence/hits, input and temporary-schema changes, configuration changes, validator/format key invalidation, corrupt/incomplete/oversized records without overwrite, missing authority, protected overlaps, parent/input/entry races, live workspace tampering and stale HEAD/commit refusal. Additions cover all seven actions with independent trusted test leases, post-commit cache failure facts, and real CLI child cache misses/hits for both groups.

`test/extreme-cache.test.mjs` adds the second-review residual #3 regression: sparse 257 MiB records for both groups, actual schema/source/patch revalidation, retained metadata-only misses, inode/size/mode/mtime identity changes, crossing the read bound, and unsafe symlink/hardlink/non-regular refusals. Fixtures use sparse truncation, not oversized buffers or content hashing. These extend `cache-poison-and-live-guard` and `traversal-links-and-root-races` without claiming authentic cache authority.

The group tests do not complete cross-group plan tests, authentic source projections, live harness enforcement, or all 84 planned cases. They do not change production Git/index/catalog/profile/stack state.
