# Occurrence actions

`index.mjs` exports API `1.0.0` and implements `resolve`, `list`, `compare`. This is the **agent-kit API version**, not a domain version. No import-time mutation occurs.

## Supported input contracts

- Extraction: the observed `extract.py` contract, fingerprint `6dfa366d2ed557260a61f2a84ea6dd9e6bb9709f84790d4ab0be0fe86f18585c`. Its actual generator has no numeric domain version or extraction JSON Schema. `adaptExtraction` checks the supported root, exact original filter/source method, pinned commits, file hashes/lengths, occurrence/definition/usage uniqueness and source identities. Unknown incompatible structures fail 2. Later additive history is retained as opaque recorded data; examples do not establish receipt or mutation authority. This is an approved read-only adapter, **not an authoritative extraction schema**.
- Catalog: `plans/content-center-gherkin-scenario-execution/schema/widget-step-patterns.schema.json`, SHA-256 `1fc9afdd96431417ae80a9449274865298e6d70501684c568eb31111f9c5f525`, draft 2020-12, without a numeric domain version. Only its exact locator/fingerprint is supported. The portable package contains a byte-identical pinned copy at `cli/schemas/widget-step-patterns.schema.json`; no domain content or fingerprint is modified. This fingerprint alone uses Ajv `strictTypes:false` because its `oneOf` alternatives supply types while the enclosing node uses `required`; all actual type assertions still execute. Other strict settings and installed ajv-formats remain enabled. Other schemas retain the shared strict settings; the group-owned validator additionally retains private complete Ajv errors for bookkeeping baseline comparison.

Known sources inspected: `/tmp/specified-in-progress-step-definitions/{extract.py,step-definitions.json}` and the catalog/schema above. Path reads obey the shared **no symlink component** rule; use an already canonical path, not a `/tmp` alias on systems where it is a symlink. The generator and recorded snapshot paths are provenance, not executable code or automatic file discovery.

## Behavior

```sh
node .ai/tools/agent-kit occurrence resolve --input <extraction> --catalog <catalog> --scenario-id campaign-list:67 --step-index 1 --source-root <repo>
node .ai/tools/agent-kit occurrence list --input <extraction> --catalog <catalog> --source-root <repo>
node .ai/tools/agent-kit occurrence compare --left <extraction> --right <extraction>
```

`--base`, if supplied to resolve/list, must equal the full pinned commit. Without `--source-root`, the invocation's current working directory is used as the consumer source root, never the containing implementation repository. Prefer an explicit absolute canonical `--source-root` for reusable invocations. Sources are read using bounded `git show <full-commit>:<safe-member>` and `git ls-tree`, never worktree adapters or index content. Feature text/hash, source-step manifest, definition registration, binding identity/regex, adapter hash and catalog mapping must join exactly. Source strings are data; no source code, regex or user module is executed. Inherited `GIT_*` variables are removed, system/global configuration is disabled, and `GIT_NO_LAZY_FETCH=1`, `GIT_NO_REPLACE_OBJECTS=1` prevent implicit object fetches/writes or replacement-ref interpretation.

Current catalog hashes must appear in explicit extraction snapshots; historical original hashes are not assumed current. Current pointers are recomputed from exact identities; current-hash references must agree. Original references remain visible separately. Missing mappings have null implementation status, not invented `missing` implementation state. Read-only list requires a complete extraction inventory for current specified/in-progress mappings, excludes other mapping states independently of verification, and derives occurrence/source-step/definition counts separately. Per-widget counts are explicitly overlapping.

Compare keys occurrences, definitions and usages by stable identity. It separately reports source snapshot facts and opaque supplemental/history differences, ignores extraction creation timestamps, and refuses a trusted delta when the same snapshot is claimed for changed recorded mapping facts. It does not reconcile policy, dereference result refs or infer product acceptance. Null target outcomes remain null.

Exits: equal comparison/action success 0; completed differences or identity/hash mismatch 1; malformed/unreadable/ambiguous/unsupported required input or missing pinned Git proof 2. Exact envelope fields are checked by `result.schema.json`; that schema is a new result wrapper, not domain authority.

## Optional immutable cache

`--cache-root <existing-canonical-isolated-directory> --allow-write --approval <external-locator>` caches only full immutable catalog/schema validation, keyed by complete content/schema hashes, exact installed validator versions and compatibility configuration. Integrity failure, malformed JSON and oversized regular records are explicit misses; corrupt records remain byte-identical and are not silently replaced. Unsafe aliases, paths and other unsafe reads remain denied; source/schema inputs still require complete bounded validation. Creation is operation-bound, exclusive-file, fsynced, guarded and read back. No cache hit substitutes source Git blobs, current catalog joins, domain policy, approval or live preimages. Ordinary invocation writes nothing. Compare has no authoritative extraction schema to cache and therefore persists no schema-validation record.

### Cleanup-result provenance

The cache callback returns a known `schema-cache-persistence` DTO **after** native file/parent fsync, exact hash/length/mode readback and the final authority check. Its fields are `{version,kind,key,path,sha256,length,mode,inputHashes,schemaHashes,validation,readback,persisted}`; it describes only immutable cache persistence, not occurrence/source/product acceptance.

`mutation-result.mjs` creates a private per-action completion scope shared with nested bookkeeping cache writers. A failed-release result is accepted only if that local callback actually returned and the error's result is the identical local object. Providers never receive the scope. Error brands, matching shapes and results from prior invocations cannot establish completion. Unbound payloads are withheld. Genuine completed cache persistence is reported as `data.cachePersistence` with denied/exit 2; incomplete source interpretation remains incomplete. Body failure plus release failure retains both safe diagnostics. No publication/release retry or fallback occurs; JSON/text output remains redacted and bounded.

## Checks and coverage

```sh
node --test .ai/tools/groups/occurrence/*.test.mjs
```

Tests map directly to these approved IDs: `occurrence-resolve-success`, `occurrence-resolve-negative`, `occurrence-list-success`, `occurrence-list-negative`, `occurrence-compare-success`, `occurrence-compare-equal`, `occurrence-compare-negative`; shared cache cases map to `cache-hit-and-input-invalidation` and `cache-poison-and-live-guard`. Additions explicitly test unsupported shapes/integers. Real CLI children and isolated committed Git blobs are used. All writes are disposable OS fixtures; no repository catalog/extraction is changed.

`review-regressions.test.mjs` adds review #3 hostile Git environment/configuration and replacement-ref isolation, plus a missing promisor blob backed only by a disposable local source (no lazy fetch/object writes). Review #7 covers retained oversized regular cache records and continued symlink/hardlink denial. These supplement `occurrence-resolve-success`, `occurrence-resolve-negative` and `cache-poison-and-live-guard`; they do not change acceptance labels.

`cleanup-provenance.test.mjs` adds second-review residual regressions for provider-branded errors before authentication/acquisition/authority checks, substituted DTOs, actual cache persistence plus failed release, and body/release failures before or after a retained cache file exists. It also exercises bookkeeping normal/recovery/no-op/proposal and all schema-cache callers, nested cache failure inside an incomplete document guard, old-error reuse rejection, JSON/text/bounded rendering and two trusted native CLI children. These supplement existing mutation-guard/cache/receipt IDs; they do not alter acceptance or plan status labels.

These are **synthetic behavioral counterparts**, not owner-selected authentic historical fixtures. Their commit/hash identities prove only the disposable fixtures. Authentic snapshot approval remains external, and these group checks are not the integrated 84-case acceptance suite.
