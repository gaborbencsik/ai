# Runtime actions

API `1.0.0`; `index.mjs` exports `execute({action, options, context})`. The shared command options and exact envelope apply. No mutation occurs on import. Actions never rebuild, install, fetch, repair or execute a discovered runtime.

- **check** reads a supported manifest and explicitly supplied runtime root. Node major 24, declared source directories, module files, artifact SHA-256/length and declared modes are checked without executing modules. Missing required files/dependencies return 2; completed identity differences return 1.
- **locate** reads `{version:'1.0.0', manifestSha256, candidates:[{root,manifest}]}`. `manifest` is a safe root-relative member. Only explicit local roots are considered. Exactly one fully checked matching manifest is required; ambiguity/not-found return 2.
- **attest** returns a deterministic common `attestation` manifest on stdout. `--output-root` uses the shared operation-bound authorization/coordination guard; the root must be absent and cannot overlap inputs. The authenticated request and lease cover both final output and the explicit temporary staging/cleanup root. Publication and readbacks remain coordinated. If release fails after a successful readback, exit 2 retains only the exact locally completed DTO, privately bound to this result invocation, and reports coordination-release-failed without retrying or exposing the raw cleanup error. A provider-thrown brand, copied DTO, or foreign invocation cannot fabricate persistence facts. No real authorization provider is supplied.

## Actual supported local capture

Without a host runtime provider, the adapter accepts only the historical native capture whose `runtime-provenance.json`, `asset-manifest.json`, `build-reuse.json` and `SHA256SUMS` hashes are pinned in `native.mjs`. Sources are the exact native files cited in the approved local plan, not fabricated generic domain fixtures.

```sh
node .ai/tools/agent-kit runtime check \
  --manifest /private/tmp/native-ui-evidence/runtime-provenance.json \
  --runtime-root /private/tmp/native-ui-evidence \
  --max-input-bytes 33554432
```

The plan's `/tmp/native-ui-evidence/` path identifies the source, but macOS `/tmp` is a symlink. Use its explicit canonical `/private/tmp/` spelling. The shared rejection of **every symlink component** is unchanged; no silent canonicalization or linked `node_modules` traversal is introduced.

The adapter projects recorded Node/base/SpecForge pins, captured asset identities, every declared package dist checksum, corresponding source-directory existence and the separate build-reuse statements. It never returns response headers, cookies, raw DOM or request payloads. Native checksums do not pin modes or every length: modes are explicitly **observed-unpinned**, and absent lengths are observed, not independently certified. The capture does not supply a normative complete dependency manifest; no generic installed-dependency completeness is claimed. Host manifests can declare module files through the supported projection.

The local `runtime.schema.json` validates **our adapter projection**, not an authoritative Product schema. Byte pins authenticate neither responsible-owner snapshot selection nor the historical build. The report states partial coverage, declared-pins-only source correspondence and unproven reproducible build. Reused supporting builds remain separate from reported isolated rebuilds.

## Host contract and stronger proof

A trusted in-process `runtime.readManifest({path,snapshot})` returns a common `runtime` manifest with `data` matching `runtime.schema.json`. Artifacts refer to declared sources; directories/modules are safe relative members. This is a fixed host capability, not a CLI plugin option or authority inferred from JSON.

`data.requestedProof` is `hash` by default or explicitly `reproducible-build`; the latter requires `data.buildReceipt` and a trusted `runtime.verifyBuildReceipt({receipt,sourceHashes,runtimeHashes})` returning true after independent verification. Missing proof returns 2; contradictory proof returns 1. The implementation cannot create that trust root. Synthetic test receipts only exercise this contract and do not substantiate an authentic independently reproducible build.

Source execution, qualification, helper-only behavior, prerequisites, target outcome and complete deliverable remain independent axes. Neither successful checks nor helper tests promote them.

## Checks and approved-plan mapping

Run `node --test .ai/tools/groups/runtime/runtime.test.mjs .ai/tools/groups/evidence/cleanup-provenance.test.mjs`.

| Exact approved plan ID | Executable coverage | Authentic boundary |
|---|---|---|
| runtime-check-success | Synthetic provider/API and trusted test CLI child; separate pinned native read-only inspection | Native inspection is not approved authentic fixture construction or complete runtime qualification |
| runtime-check-negative | Missing declared module/API and CLI child, exit 2 | Synthetic |
| runtime-check-stale-hash | Stale loader/API and CLI child, exit 1 | Synthetic counterpart |
| runtime-locate-success | Explicit matching root/API and CLI child; separate native source inspection, exit 0 | Synthetic counterpart plus current read-only inspection; approved native fixture selection remains gated |
| runtime-locate-negative | Ambiguity/API and CLI child, exit 2 | Synthetic counterpart |
| runtime-attest-success | Weak attestation/API and CLI child; separate native stdout attestation, exit 0 | Synthetic counterpart plus current source inspection, not authentic build proof |
| runtime-attest-negative | Contradictory test receipt/API and CLI child, exit 1 | Synthetic counterpart |
| weak-versus-rebuild-attestation | Weak versus simulated independent receipt, exit 0 | Explicitly synthetic provider only |
| strong-attestation-proof-unavailable | Requested strong receipt absent/API and CLI child, exit 2 | Synthetic counterpart; authentic independent build authority absent |
| stdout-readonly-default | Stdout attestation leaves disposable fixture listing unchanged | Runtime portion only |
| all-mutation-guards | Missing guard, trusted isolated publication/readback; central cleanup-provenance tests reject forged publication/cache claims and retain only actual callback completion | Runtime portion only |

Additional tests cover direct API usage errors and absent built-in support for arbitrary manifest-shaped JSON. Other groups' actions and the full approved 84-case suite are not claimed here. Cache records contain only immutable schema validation; runtime files are freshly read regardless of a cache hit. Cache persistence still requires authenticated authorization and an isolated root.
