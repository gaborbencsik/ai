# Metrics actions

API `1.0.0`; shared options, exact envelope and exits. All default actions are read-only. No raw sessions are copied, persisted, dumped or modified. Optional report/cache publication requires the shared authenticated operation-bound guard; no authentic authorization provider is supplied.

## Actual saved-Pi adapter

**extract** accepts supplied bounded UTF-8 JSONL with the installed **session version 3** header and explicitly known entry types. It does not load SessionManager (which can migrate/rewrite files), silently skip malformed JSON, migrate old versions or interpret future versions.

Contract sources inspected:

- Installed Pi release `1.7.0`, `@earendil-works/pi-coding-agent/docs/session-format.md`
- `@earendil-works/pi-coding-agent/dist/core/session-manager.d.ts`
- Installed `dist/core/session-manager.js:1230–1344`, actual `createBranchedSession` header/copy/parent-link behavior
- `@earendil-works/pi-coding-agent/docs/message-types.md`
- `@earendil-works/pi-ai/dist/types.d.ts`, especially Usage and assistant/tool-result metadata

The projection contains ids/parents, entry ISO timestamps converted to milliseconds, provider/model labels, assistant top-level tool ids/names, tool-result names/ids, nested-call ids/names/recorded durations/completeness and numeric usage attribution. Message content, prompts, arguments, errors, responses, summaries, custom payloads, credentials and headers are omitted. Parent-session paths become only a hash, not exposed paths or automatically resolved sources. Source-byte and redacted-projection hashes remain separate.

Raw saved entries form trees. Supplied branches with supported origin interpretation are accounted, including usage entries with arbitrary `kind`, explicitly recorded tool-result usage, compaction usage and branch-summary usage. Context edits do not erase raw accounting. Unambiguous session/id tuple keys deduplicate repeated imports and reject conflicting records; repeated numeric values alone are **not** evidence of duplicated usage. Parent links must be present in the supplied session projection. Imported ancestry must preserve the original explicit session/event identity; an unresolved parent-session path does not authorize automatic cross-file attribution.

Malformed JSONL, missing required identities/timestamps, unsupported versions/types and invalid numeric/subset values fail 2 without a trusted aggregate or payload diagnostic. Missing optional assistant usage is honestly unknown. An ordinary non-usage tool result does not imply a missing model-usage observation. A tool result's explicitly recorded usage contributes separately.

The authored `metrics.schema.json` validates our strict allowlisted projection, not arbitrary raw sessions. A trusted in-process `metrics.readEvents({snapshot,projectionPolicy})` can supply the same supported projection; raw extra fields are rejected. Metrics format compatibility does not establish authentic snapshot selection. Only the separate trusted `snapshots.verifySelection` capability can verify that boundary; the default is unauthenticated. No authoritative authentic fixture was constructed.

## Copied ancestry

A valid Pi v3 fork/clone can have a later header while copied entries retain older timestamps and IDs. `createBranchedSession` also re-chains parents after omitted labels. These are not malformed records. The built-in parser returns exit 2 with **unsupported-session-ancestry**, not incomplete-source, when a parent-session locator or pre-header entries require origin interpretation. It emits no reattributed events and never discovers/reads the parent path automatically. A locator, byte digest or snapshot-selection approval alone does not establish event origin.

The existing trusted `metrics.readEvents` callback can verify explicitly authorized ancestor snapshots and return the supported projection with an optional group-owned `ancestry` DTO:

```js
{
  version: '1.0.0', childSessionId, childSha256, parentReferenceSha256,
  sources: [{sessionId, sha256, length}],
  entries: [{id, originSessionId, originParentId, originParentSessionId, entrySha256}]
}
```

The host must independently verify actual ancestor bytes, canonical origin IDs/parents, native copy/re-chaining behavior and allowed source selection before returning this interpretation. The DTO is evidence **from trusted in-process code**, not a JSON authority provider or a new shared capability. It cannot invent origins from timestamps. `entrySha256` binds the canonical full child entry privately; payloads are never returned. The group checks child hash/length/locator binding, complete unique child mappings, declared origin sources and exact allowed projected facts. Missing/contradictory proof returns unavailable-ancestry-proof 2. No authentic ancestry-verification host is supplied.

Copied events use their explicit original `sessionId` and canonical parent ID, so parent/child imports deduplicate without moving inherited usage to the child. A new child event whose parent originates in another session uses optional projection-only `parentSessionId`; this is not an invented native session field. Parent references and interval bounds are validated against the declared source projection. Loaded reports retain recorded host mappings; they do not authenticate an earlier callback or establish responsible-owner snapshot approval. Synthetic native-shaped fork fixtures exercise this contract, not authentic fork qualification.

## Measured reports

**summarize** accepts a validated common `metrics` wrapper. Supported metric definitions are declared in `pi.mjs`; unsupported required definitions and conflicting ids return 1 rather than a trusted aggregate.

- Elapsed milliseconds are the **union of supplied session-envelope intervals**, not summed parallel durations and not active duration. `activeDurationMs` remains null; recorded assistant response durations remain separate source facts.
- Top-level and nested calls are separate. Incomplete or unrecorded tool-result nested metadata makes the complete `nestedCallCount` null; `knownNestedCallCount` reports only explicitly recorded calls.
- Tokens preserve input/output/cache semantics. Reasoning/image/cache-retention subsets are not added again. Unknown totals stay null; partial known sums are separately labelled with missing-data counts.
- `cost.totalFromProvider === true` alone identifies recorded provider billing. Numeric `cost.total` otherwise remains a separately labelled recorded catalog estimate. No prices are invented. Costs are not rounded, fabricated or allocated from proxy-wide limits.
- Coverage, independent source/qualification/helper/prerequisite/target/complete axes and attribution remain explicit. A bounded supplied cohort is not evidence for all ten commits or a causal model-quality/product conclusion.

**compare** takes two validated projection manifests. Comparable known differences return 1; equal known facts return 0. Definition/coverage mismatch or requested required unknown measures return 1 and identify noncomparability. Invalid/unavailable required input returns 2.

`data.requiredMeasures` may explicitly request any supported report measure, including `usage.totalTokens` or `usage.providerCost`. Its default is elapsed/event/top-level/nested counts. Required null values are noncomparable **even when both sides are null**, and their deltas remain null. Unknown optional cost alone does not fail an otherwise equal bounded comparison. Results declare compared required/optional measures and unknowns; no unknown value is silently converted to zero.

## Persistence and canonical paths

`--output-root` must be absent and disjoint from input. The authenticated request/lease covers **both the final root and the explicit temporary staging root**, including cleanup. Candidates are fsynced before root publication and final exact readbacks. If lease release subsequently fails, exit 2 retains only the exact locally completed callback DTO, privately bound to this result invocation, and adds the fixed coordination-release-failed diagnostic. A provider-thrown brand, substituted object, or foreign invocation cannot mint publication/cache facts; primary failures remain primary. No retry or raw cleanup error is emitted. No real report/cache publication occurred.

Cache storage uses only shared pure immutable validation records and an authenticated isolated cache root. Protected input/output roots are checked before cache publication. No live source, approval, coordination or readback acceptance is cached. On macOS use explicit `/private/tmp/` fixture/native paths; shared `/tmp` symlink rejection is unchanged.

## Checks and approved-plan mapping

Run `node --test .ai/tools/groups/metrics/metrics.test.mjs .ai/tools/groups/evidence/cleanup-provenance.test.mjs`.

| Exact approved plan ID | Executable coverage | Authentic boundary |
|---|---|---|
| metrics-extract-success | Synthetic saved-Pi parser/API/CLI child; separate bounded actual four-source read-only inspection and independent allowed-field counts | No approved frozen authentic fixture was constructed |
| metrics-extract-optional-usage-unknown | Missing optional usage remains null with exact id/missing count, exit 0 | Explicitly synthetic |
| metrics-extract-negative | Malformed/truncated record and unsupported version; valid native-shaped copied ancestry gets a distinct interpretation limitation without proof, API/CLI child exit 2 | Synthetic counterpart, not authentic source mutation |
| metrics-summarize-success | Overlapping intervals yield 15000ms union; duplicate event deduplicated, CLI child exit 0 | Explicitly synthetic |
| metrics-summarize-negative | Conflicting event id rejects aggregate, CLI child exit 1 | Explicitly synthetic |
| metrics-compare-success | 73/17 and 1186557/187448ms values yield exact descriptive deltas, CLI child exit 1 | Synthetic numeric counterpart; original audit cohort was not requalified |
| metrics-compare-equal | Known equality/optional cost null, CLI child exit 0 | Explicitly synthetic |
| metrics-compare-negative | Unsupported definition/required noncomparability, CLI child exit 1 | Synthetic |
| parallel-and-codemode-accounting | Supported saved-tree shape, branches/usage/subsets, separate top/nested ids; verified test-host fork origin mappings preserve cross-session dedup and reject wrong bindings | Synthetic counterpart, not observed invented nested calls |
| no-ten-commit-price-or-causal-inference | Bounded coverage/cost-null/caveats/axes | Synthetic counterpart; authentic complete cohort absent |
| stdout-readonly-default | Extraction leaves disposable fixture files unchanged | Metrics portion only |
| all-mutation-guards | Missing guard/default authority refusal; isolated report/readback; central cleanup-provenance tests reject forged publication/cache claims and retain actual completion only | Metrics portion only |

Additional cases cover both-null required usage/cost, partial nested metadata, ordinary non-usage tool results, composite-id collisions, invalid numeric subsets and trusted projection allowlist enforcement. Native saved-source tests inspect/hash only allowed facts internally; they emit no full payloads and create no authentic snapshot, live report or cache.

Other groups and the complete approved 84-case suite remain integration responsibilities; these tests do not claim full functional acceptance.
