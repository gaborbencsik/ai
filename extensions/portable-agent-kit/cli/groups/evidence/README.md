# Evidence actions

API `1.0.0`; exact shared envelope and options. `index.mjs` never prints or mutates on import. `io.mjs` also supplies local bounded-input, publication and immutable-validation helpers to the owned runtime/metrics implementations; it is not a new CLI action or externally loaded plugin.

## Contracts

**pack** consumes the shared common `evidence` wrapper with `data` matching `evidence.schema.json`:

```js
{
  adapter: 'explicit-evidence-v1',
  inclusion: [{path, ignored, includeIgnored, sensitive, includeSensitive}],
  references: [{reference: 'result:owner#1', resolution: 'unresolved'}],
  requestedProof: 'metadata',
  limitations: ['Explicit acceptance limitations'],
  runtimeHashes: []
}
```

Each artifact has safe path, SHA-256, length, Git mode, role and declared source identity. The inclusion list matches the artifact allowlist exactly. There is no recursive source discovery, archive extraction, implicit ignored collection or raw secret diagnostic. `manifest.json` and repository control members are reserved. Reads reject every symlink component and all hardlinked inputs. Content is bounded per file and in aggregate.

Repository ignore policy is checked read-only using `git check-ignore --no-index`. Actual ignored artifacts need explicit per-artifact inclusion even if their declaration falsely says otherwise. Outside a Git repository there is no Git ignore policy; declared ignored artifacts still need explicit inclusion. Known secret patterns/credential filenames refuse undeclared sensitive content; this is defense-in-depth, not a comprehensive sensitive-content classifier. Ordinary explicitly declared nonsensitive bytes are independently usable under the normal publication guard. The responsible authority must review exact input hashes and scope.

Sensitive publication requires explicit sensitive inclusion **and** the separate trusted `sensitive.authorize`/`restrict` capability. No authentic provider is supplied. Synthetic providers in tests do not authorize real secret inclusion. Output roots are mode 0700, and sensitive verification checks root restrictions. No sensitive content is emitted in results.

The output root must be absent and must not overlap input roots/files. The operation-bound request binds canonical output and the explicit temporary staging/cleanup root, input hashes and base. The lease covers both roots. The shared guard authenticates and holds exclusive coordination through fresh input/ignore/authority checks, staged candidate fsyncs, root publication, parent fsync and exact byte/mode readbacks. Existing output is never replaced. A failed readback returns recovery-required rather than success; no retry or rollback is attempted. A subsequent failed lease release returns exit 2 with the fixed coordination-release-failed diagnostic while retaining the known callback's published/verified root receipt. Cache callbacks likewise retain completed persisted/verified facts. Cleanup data is accepted only after a locally successful callback returned the exact same immutable DTO object, bound privately to that result invocation. A provider-thrown branded error, DTO clone/substitution, or receipt replay from another invocation cannot establish publication/cache facts. The local completion marker/factory is not exported. Primary body failures retain their primary diagnostic plus cleanup uncertainty; arbitrary error/completed-result payloads are not serialized. This does not establish an authentic authorization mechanism by itself.

**verify** reads an already supported evidence wrapper, confined artifact hashes/lengths/modes and the complete root allowlist. Missing/stale/extra artifacts return 1; unsafe/unreadable/unsupported inputs return 2. It never repairs bytes. Source/runtime hash claims must refer to declared identities; these are recorded claims, not independently authenticated provenance. Axes remain unchanged; a verified allowlist is not scenario/Product acceptance.

**compare-code** consumes common `code` wrappers whose data matches `code.schema.json`:

```js
{adapter:'committed-code-v1', repo, commit, references:[], requestedProof:'metadata', prose:'optional evidence prose'}
```

Every `code` artifact requires a committed source with the exact commit and blob. Bounded read-only Git commands verify commit/tree/path/blob/mode and read committed bytes, never dirty target content. Equality compares safe paths, exact bytes and modes. Evidence prose has a separate difference flag and cannot create a code mismatch. Equal code returns 0, valid differences or contradictory committed claims return 1, unavailable required proof returns 2. Raw Git stderr/content is withheld. Each read strips inherited `GIT_*` variables, disables system/global configuration, replacement objects and lazy fetching, and forbids every transport protocol. The explicit canonical local root cannot be redirected by `GIT_DIR`/`GIT_WORK_TREE` or environment-injected configuration. Missing promisor objects return unavailable-proof without invoking a remote helper or changing object storage.

## Opaque references and gates

Refs remain exact opaque `unresolved` metadata by default; no resolver is needed for metadata pack/verify/compare. Setting `data.requestedProof:'dereferenced'` requires an authorized exact resolver. Missing resolution returns unavailable-proof 2, not an invented path or approval. A supplied proof must contain the exact reference plus `{repo,commit,path,blob,sha256,length,mode}` and must independently match committed bytes. Resolution never implies acceptance.

Actual native runtime/report/asset files cited by the plan remain source material. No approved authentic evidence fixture was constructed, no live source/runtime/session was changed, and no real publication occurred. The locally authored schemas describe new output projections, not preexisting normative domain authority.

## Cache and checks

Immutable records use the shared pure `immutableKey/cacheRecord/inspectCache` API, complete input/schema hashes, installed Ajv/ajv-formats versions and explicit configuration. Hits cache only schema findings. Artifact/current-source/ignore/authority/readback checks remain fresh. Corrupt records, including oversized existing regular records, are explicit misses and are retained unchanged while actual source validation runs fully. Oversized records report cache-miss-oversized-record. Unsafe aliases and paths still fail closed; no input-bound relaxation permits their use. New records use the shared authenticated persistence guard; default invocations create no cache. No live cache write was performed.

Run `node --test .ai/tools/groups/evidence/evidence.test.mjs .ai/tools/groups/evidence/cleanup-provenance.test.mjs`.

`cleanup-provenance.test.mjs` adds 25 explicitly synthetic `all-mutation-guards` counterparts across evidence/runtime/metrics publication and cache paths: forged errors before authentication/assertion cause no writes, actual completed callbacks survive release failure, copied/replayed DTOs cannot substitute receipts, and primary diagnostics remain intact. Concurrent result invocations cannot consume each other's pending completion.

| Exact approved plan ID | Executable coverage | Boundary |
|---|---|---|
| evidence-pack-success | Exact allowlist and opaque metadata via trusted test CLI child, exit 0 | Synthetic counterpart; authentic selection and real publication authority gated |
| evidence-pack-negative | Declared/actual ignored exclusion and undeclared secret refusal, exit 2 | Synthetic |
| evidence-verify-success | Root/artifact identities and unchanged axes, CLI child exit 0 | Synthetic counterpart |
| evidence-verify-negative | Missing/tampered/extra artifacts, CLI child exit 1 | Synthetic counterpart |
| evidence-compare-code-success | Real isolated committed blobs; prose/dirty target ignored; hostile inherited Git variables/global configuration/replacements cannot redirect proof, CLI child exit 0 | Explicitly synthetic Git fixture |
| evidence-compare-code-negative | Changed committed byte and executable mode, CLI child exit 1; missing promisor object refuses offline proof without a remote-helper call or object writes | Explicitly synthetic Git fixture |
| opaque-semantic-ref | Requested resolver absent, exit 2; test resolver proof checked against Git | Synthetic counterpart |
| opaque-reference-metadata | Pack/verify preserve opaque refs without resolver | Synthetic counterpart |
| explicit-sensitive-inclusion | Separate trusted test-only authorization/restriction and exact readback | No authentic sensitive authority claimed |
| qualification-not-complete | Passed helper qualification does not promote source/target/complete axes | Evidence portion, synthetic counterpart |
| all-mutation-guards | Missing/wrong/revoked authority and root refusal; exact locally completed publication/cache DTO identity survives failed release, while provider-forged/substituted/replayed cleanup claims cannot create facts | Evidence portion only |
| traversal-links-and-root-races | Traversal/symlink/hardlink refusals and deterministic publication-parent switch with retained staging | Evidence portion, not every cross-domain race |
| cache-hit-and-input-invalidation | Guarded disposable cache hit/input miss; pure schema/validator/config key changes | Synthetic immutable validation, not authentic catalog fixture |
| cache-poison-and-live-guard | Corrupt/oversized regular cache miss with fresh validation and unchanged record; unsafe symlinks/hardlinks still rejected; live revoked guard denies publication | Evidence portion, not Git/bookkeeping race acceptance |
| usage-and-missing-input | Real trusted test CLI children for all nine owned actions return 2 without artifacts | Owned-action portion only |
| json-text-parity | Real evidence verify JSON/text children return identical facts | Evidence counterpart; original occurrence authentic fixture remains gated |
| first-proxy-restriction | One synthetic attempt, terminal boundary and no continuation | Offline contract only, not live harness enforcement |
| nonrestriction-and-out-of-scope | Nonrestriction allows local boundary; restriction stops even absent provider | Offline contract portion only |

Additional tests cover actual Git ignore policy, denied source-overlapping cache roots, explicit authorized staging/cleanup paths, limits, exact envelope and redacted JSON/text parity. The approved 84-case suite and other domain actions require integration; this directory does not claim full-suite acceptance. macOS native source reads must use explicit `/private/tmp/` paths rather than weakening the shared `/tmp` symlink rejection.
