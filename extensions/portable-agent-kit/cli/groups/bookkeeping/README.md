# Bookkeeping actions and external document boundary

`index.mjs` implements `propose`, `validate`, `apply`, `verify` with the exact agent-kit API `1.0.0` envelope. The new intent/proposal/receipt wrappers use that version; **actual extraction/catalog documents do not acquire a numeric domain version**. `bookkeeping.schema.json` describes only new wrappers. It is not an authoritative extraction schema or permission to insert domain fields.

## Default behavior and gates

- `propose --input <extraction> --catalog <catalog> --proposal <intent>` creates exact preimages/candidates from explicit intent. Default stdout only, with `validation.status: unvalidated`. It checks observed source/selection literals and catalog occurrence membership but does not establish authoritative receipt/status policy or committed source acceptance. With a trusted documents provider it also reports full domain validation. Optional `--output-root <existing-canonical-directory>` persists `proposal.json` only under external publication approval, fsync and readback.
- `validate --proposal <proposal> --input <extraction> --catalog <catalog>` independently checks full schemas, exact reconstructed delta, history/null/source preservation and live preimages. It requires trusted **actual** document schemas/policy. Missing providers return unavailable 2; completed candidate/preimage mismatches return 1. No default domain authority or inferred status is supplied.
- `apply --proposal <proposal> --input <extraction> --catalog <catalog> --allow-write --approval <locator>` requires fresh authoritative validation, authentication, coordinated ownership and approved fsync/rename durability. It implements actual staged/fsynced per-file publication and a durable operation journal behind these gates.
- `verify --manifest <receipt> --input <extraction> --catalog <catalog>` requires the trusted document contract, verifies the proposal/hash/history/source identities, durable journal and both current hashes/modes. A partial pair or false completed receipt is mismatch 1; it does not repair anything or promote product acceptance.

No production adapter authenticates approvals, establishes locks or defines mutable extraction schema/pointers. This code therefore **does not enable real repository bookkeeping publication** by itself. Trusted synthetic providers live only in `test-support.mjs` and are not production defaults or CLI-loadable plugins. Actual external trust must be integrated/reviewed by the responsible owner; JSON documents, provider identity strings and test success are not authority.

## New intent/proposal DTO

An intent has exact keys:

```text
version: "1.0.0"
kind: "bookkeeping-intent"
operationId: nonempty stable string (maximum 256 characters)
source: {commit, occurrenceId, scenarioId, stepIndex, sourceStepId,
         definitionId, bindingId, catalogPointer, selection}
publication: {root, journal}
deltas: [{document, pointer, operation, before, value}]
```

`commit` is a full Git object identifier; `stepIndex` is zero-based; `occurrenceId` is the exact `scenarioId/stepIndex` literal. `selection` is `selected` or `supplemental`, never inferred from results. Selected identity must match the original observed extraction inventory; an original selected item cannot be relabelled supplemental. `catalogPointer` must identify a catalog object scoped to the exact occurrence. `root` must be an existing canonical publication root containing both files; `journal` is a safe relative member. No automatic root creation, path discovery, snapshot dereferencing or schema inference occurs.

Each delta names `document: input|catalog`, a nonroot RFC 6901 pointer, `operation: replace|append`, the exact JSON `before` value and explicit `value`. `append` requires an existing array and appends one entry; `replace` requires an existing member. Duplicate JSON keys, unsafe special members, absent pointers and overlapping edits are rejected. Source-span editing retains unrelated JSON text byte-for-byte; new values are serialized deterministically. The DTO cannot silently invent an operation-record field in a domain document.

The proposal has exact `{version,kind:"bookkeeping-proposal",operationId,intent,root,journalPath,files,preservationHash}`. Exactly two files, in `input`,`catalog` roles, contain `{document,path,mode,preimage,candidate}`; each image is `{text,sha256,length}` with full UTF-8 JSON bytes/hash/length. Full proposal identity is SHA-256 of canonical JSON. The external receipt is `{version,kind:"bookkeeping-receipt",proposal,proposalHash,journalPath,journal}`. Operation IDs live in these wrappers and journal, not inferred domain storage.

Default unvalidated proposal output contains complete source JSON images as required by the plan. Inputs must be explicitly supplied nonsensitive documents. Recognized credential fields/patterns in parsed preimages or candidates are rejected before embedding their JSON text, because string-level renderer redaction cannot safely cleanse nested JSON images while preserving their exact bytes. This conservative block is not proof of general sensitive-content classification or sensitive publication authority. A truncated rendering is not a byte-exact publishable proposal; embedded image hashes will fail validation.

## Trusted `documents` provider DTO for later core integration

The shared capability methods remain unchanged. Providers are trusted in-process host code supplied through `createAdapters`, never arbitrary user JSON.

### `readSchemas({input,catalog,snapshots})`

`snapshots` contains exact preimage `{path,sha256,length}` identities. Return exact:

```text
{
  contractIdentity: nonempty authoritative contract selector,
  schemaArtifacts: [
    {role:"input", path:<schema>, sha256:<full digest>},
    {role:"catalog", path:<schema>, sha256:<full digest>}
  ],
  allowedDeltas: [{document:"input"|"catalog", pointer, operation:"replace"|"append"}],
  historyPolicy: {
    appendOnly:[{document,pointer}], immutable:[{document,pointer}], preserveNulls:true
  },
  selectionPolicy: {selectedInventory:"preserve", supplemental:"separate"},
  operationRecordPolicy: {storage:"external-proposal-journal"}
}
```

No pointer wildcards or ancestor authorization is inferred. Schema fingerprints are read and checked; all candidates and preimages are validated in full, using installed validators only. The pinned actual catalog schema has its documented fingerprint-specific Ajv authoring-lint compatibility setting; no authoritative extraction schema was authored from examples. Missing/unsupported schemas fail closed. This implementation supports external operation records only; any real domain operation-field policy would require separately approved extension.

### `validateDelta({preimages,candidates,intent,baselineFindings})`

Each image snapshot is `{document,path,sha256,length,mode,bytes,value}`. The provider must independently validate **full authoritative candidate schemas**, exact intent/allowlist, source references, original provenance, append-only history, selected/supplemental identity and all allowed statuses. Return exact:

```text
{
  valid: boolean,
  findings:[{code,pointer,document}],
  baselineFindings:[{code,pointer,document}],
  inputHashes:[<input preimage digest>,<catalog preimage digest>],
  candidateHashes:[<input candidate digest>,<catalog candidate digest>],
  contractIdentity:<same selector as readSchemas>
}
```

Arrays are bounded; findings contain only redacted code/pointer/document facts. Independent baseline/schema facts are retained privately before provider invocation; providers receive detached copies of image values/bytes, intent and baseline findings. Every independently observed baseline schema finding must remain visible. Private independent identities include document/schema fingerprint, instance pointer, keyword, schema pointer and full applicable Ajv constraint params; the external DTO remains `{code,pointer,document}`. A new type failure cannot be hidden by an existing enum failure at the same pointer, nor can different missing-required constraints be collapsed. Complete private errors are recomputed on cache hits whose bounded DTO omits them. Provider semantic baseline additions may be reported, but **cannot suppress independently observed new candidate schema failures**. Hash/contract binding is mandatory; a bare boolean is rejected. Immutable schema cache hits cannot substitute this fresh independent domain validation.

Local preservation checks additionally retain original extraction metadata, source files, counts and selected core identities; preserve every existing null and existing pointer; preserve trusted immutable/history prefixes. Supplemental deltas cannot modify original selected scope/counts. Explicit mapping changes never infer source execution, qualification or complete-deliverable status.

## Publication, recovery and idempotency

The authorized path request covers both documents, journal and all staging members, bound to the proposal bytes, source commit and preimage/candidate hashes. Paths are canonical/confined/distinct, symlinks and hardlinks are rejected. The supplied proposal cannot alias publication paths. Durability must be externally approved both before and under the lease.

1. Under external coordination, fresh-check source proposal, complete domain validation, both documents and journal.
2. Exclusively create candidate members beside each target, preserve approved modes, fsync their bytes and parent directories.
3. Exclusively stage/fsync the pending two-file journal, replace it atomically, fsync its parent and read it back before any document replacement.
4. Immediately before each per-file rename, fresh authority/path/target-preimage/staged-candidate hash/mode checks run. Rename one file, fsync its parent, read it back, durably record that result in the journal before replacing the other.
5. Require both final candidate hashes/modes and a durable completed journal/readback while retaining coordination. The journal remains as the external operation record.

A crash/lost lease/replacement failure retains the last durable pending journal and candidates; output is denied 2 with recovery-required. No rollback, automatic retry or fallback occurs. The journal's pending marker is conservative: a crash between rename and journal replacement can leave more actual candidate files than `published` flags, so fresh hashes—not flags alone—classify recovery.

Recovery uses the existing action with `--recovery-journal <exact-journal>`, the exact proposal, `--allow-write` and **fresh recovery-purpose authorization**. The host must authenticate distinct recovery authority, not accept the original publication approval. Contradictory current hashes/modes or bound operation/payload identities refuse publication. Recovery replaces only remaining preimages; every already-visible candidate is fsynced through a verified regular-file descriptor, its own parent directory is fsynced, and its hash/mode/identity are read back under fresh recovery authority before it is marked published or the journal completes. This also covers a native crash immediately after rename, before directory fsync, when documents and journal have separate parents. An interrupted journal candidate may be rewritten only after its exact proposal binding and writable-descriptor/path inode identity are checked. Identical completed operation reapply is a guarded verified no-op with no duplicate history or journal mutation. Conflicting ID/payload reuse is denied.

The whole guarded callback returns its complete receipt/readback result before lease release. The private per-action completion scope in `../occurrence/mutation-result.mjs` accepts cleanup facts only after an actually completed local callback and an exact object-identity match; an error brand, matching shape or previously completed invocation cannot fabricate a receipt. Providers never receive this scope. A genuine `MutationCleanupError` from failed release retains those actual publication facts with denied/exit 2 and a safe coordination diagnostic; substituted/unbound payloads are withheld, and completed publication is never retried or relabelled as absent. Combined body/release failure retains the primary diagnostic plus cleanup uncertainty. Guarded proposal persistence similarly retains its exact file hash/length on failed release; an idempotent no-op retains its verified journal without rewriting it. Normal JSON/text rendering remains redacted and bounded; truncation is explicit and never changes denied exit 2 to success.

Bookkeeping's propose/validate/apply/verify schema-cache callers share that same local scope. Their cache callback returns the verified `schema-cache-persistence` DTO before release. A cache release failure retains only `data.cachePersistence` (hashes, length/mode, schema/input identities, validation findings and exact readback), not a fabricated document receipt or a completed action claim. A nested cache completion inside an incomplete outer document guard remains cache-only. If a cache body fails before returning—even with a retained file—no completed cache receipt is accepted; primary and cleanup diagnostics remain visible with exit 2 and no retries.

There is **no globally atomic two-file guarantee and no POSIX hash-CAS rename guarantee**. The authentic coordination policy must exclude every competing writer, including nonparticipating filesystem processes, through rename/readback. Immediate fresh checks detect injected changes before the syscall, but cannot replace that external exclusion guarantee. Real publication remains closed without it.

## Tests / approved ID map

```sh
node --test .ai/tools/groups/bookkeeping/*.test.mjs
```

| Approved IDs | Executable coverage |
|---|---|
| `bookkeeping-propose-success`, `bookkeeping-propose-negative` | stdout-only unvalidated exact proposal, history/null/source/selection preservation, unknown source refusal |
| `bookkeeping-validate-success`, `bookkeeping-validate-negative` | trusted CLI validation and explicit negative history mismatch |
| `bookkeeping-apply-success`, `bookkeeping-apply-negative` | trusted CLI child publication; partial failure and no implicit recovery |
| `bookkeeping-verify-success`, `bookkeeping-verify-negative` | trusted CLI readback; false completed/partial pair mismatch |
| `crash-before-and-between-renames` | independent stops with zero, one and two candidates; retained pending journal |
| `authorized-recovery-readback`, `recovery-contradictory-journal` | fresh distinct recovery approval, exact remaining replacement, third-hash refusal |
| `idempotency-and-supplemental-history`, `idempotency-conflicting-operation` | no-op with old/new supplemental receipts preserved; conflicting reuse denied |
| `pointer-and-baseline-preservation` | rewritten old history rejected while baseline findings remain visible |

Additional cases cover deterministic span edits/escaped pointers, duplicate keys/overlapping pointers, wrapper schemas, unavailable trust/durability, hash-bound reports, a buggy provider's forged baseline, final-guard document/stage interference and interrupted journal-candidate recovery. Test providers are explicit synthetic schemas/policies in disposable OS roots; tests never publish actual repository JSON. Child processes exercise the real parser/loader/result/exit code API with trusted host injection only in a disposable test runner.

`review-regressions.test.mjs` adds focused counterparts for:

- Review #1: native faults immediately after each document rename but before parent fsync, with separate input/catalog/journal directories; recovered file/parent sync before journal replacement; failed file sync, parent sync or recovery authority cannot certify completion (`crash-before-and-between-renames`, `authorized-recovery-readback`).
- Review #4: existing enum versus new type failure at one pointer, and different required constraints at one pointer/schema location, including immutable cache hits (`pointer-and-baseline-preservation`).
- Review #7: oversized bookkeeping schema-cache records remain retained misses while full source validation succeeds (`cache-poison-and-live-guard`).
- Review #2 caller integration: successful publication plus failed release preserves completed receipt/readbacks in JSON, text and bounded output; failed body plus failed release preserves both diagnostics; no-op and guarded proposal persistence facts also survive cleanup failure (`bookkeeping-apply-success`, `bookkeeping-apply-negative`, `idempotency-and-supplemental-history`, `stdout-readonly-default`). Shared code remains separately owned.

Second-review residual coverage is in `../occurrence/cleanup-provenance.test.mjs`: provider-thrown branded DTOs before publication (authenticate/acquire/assertHeld, schema/delta/durability providers); genuine failed-release receipts for normal apply, recovery, no-op and persisted proposals; all four bookkeeping schema-cache actions; incomplete/nested callback paths; old cleanup-error reuse; primary plus release failure; redacted/bounded rendering and native CLI children. Shape alone never supplies result provenance. Shared core and other groups are not edited by these corrections.

These focused synthetic counterparts do **not** establish authentic fixture selection, actual external human authorization, real lock/durability policy, live harness enforcement, product acceptance, or the integrated 84-test suite. No installs, network, shared index, live bookkeeping, commit/push or profile changes occur.
