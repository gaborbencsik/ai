# Read-only call examples, not executable promises

These are **prompt-to-tool templates** using actual `{action, options}` wrapper schemas, not shell commands or fabricated fixtures. The illustrative files are not created or asserted to exist. Before calling, substitute only user-selected supported nonsensitive inputs **inside the approved canonical consumer root**; validate indirect roots too. `/private/tmp/agentkit-consumer` illustrates an already owner-selected cwd, not an extra-root grant or instruction to change cwd. Use the registered tool only when available and allowed. See [gates](gates.md) before interpreting results.

## Task selection

Prompt: “For the supplied supported extraction/catalog and committed consumer source, resolve scenario `campaign-list:67`, step index 1; report exact joins, nulls and missing proof.” The ID/index must actually exist in the selected source; do not infer them from this example.

```json
{"tool":"agentkit_occurrence","params":{"action":"resolve","options":{"input":"/private/tmp/agentkit-consumer/extraction.json","catalog":"/private/tmp/agentkit-consumer/catalog.json","source-root":"/private/tmp/agentkit-consumer/repo","scenario-id":"campaign-list:67","step-index":1}}}
```

## Workspace review

Prompt: “Verify this existing supported workspace manifest against its declared committed source; do not create or repair it.”

```json
{"tool":"agentkit_workspace","params":{"action":"verify","options":{"manifest":"/private/tmp/agentkit-consumer/workspace.json","source-root":"/private/tmp/agentkit-consumer/repo"}}}
```

## Native runtime gate

Prompt: “Only if the owner has approved the fixed canonical native root and exact pinned capture, report declared runtime checks; otherwise state the missing root/capability. Do not rebuild or call a generic provider.” **Not a newly qualified positive**; a default consumer outside this root must not call it without owner-fixed host-code policy.

```json
{"tool":"agentkit_runtime","params":{"action":"check","options":{"manifest":"/private/tmp/native-ui-evidence/runtime-provenance.json","runtime-root":"/private/tmp/native-ui-evidence","max-input-bytes":33554432}}}
```

## Evidence review

Prompt: “Verify the supplied supported evidence allowlist; preserve unresolved refs and qualification limits.”

```json
{"tool":"agentkit_evidence","params":{"action":"verify","options":{"manifest":"/private/tmp/agentkit-consumer/evidence.json","format":"json","max-bytes":51200}}}
```

Prompt: “Compare these supported committed-code manifests; report code equality independently of prose.”

```json
{"tool":"agentkit_evidence","params":{"action":"compare-code","options":{"left":"/private/tmp/agentkit-consumer/code-left.json","right":"/private/tmp/agentkit-consumer/code-right.json"}}}
```

## Review delivery, never publish

Prompt: “Check the reviewed candidate's exact two-file scope, full committed base/preimages and bounded preservation. Stop on stale identity.” The example base must be replaced with the actual approved full commit; it is not an observed commit.

```json
{"tool":"agentkit_delivery","params":{"action":"check","options":{"task":"/private/tmp/agentkit-consumer/task.json","repo":"/private/tmp/agentkit-consumer/repo","base":"1111111111111111111111111111111111111111","candidate":"/private/tmp/agentkit-consumer/candidate.json"}}}
```

Prompt: “Verify the supplied supported committed receipt, not dirty bytes. Preserve the unqualified positive-wrapper-receipt boundary; do not claim publication from this template.”

```json
{"tool":"agentkit_delivery","params":{"action":"verify","options":{"manifest":"/private/tmp/agentkit-consumer/delivery-receipt.json","repo":"/private/tmp/agentkit-consumer/repo"}}}
```

## Bookkeeping proposal and explicit blockers

Prompt: “Produce a stdout-only proposal from this supported explicit intent; label it **unvalidated**, do not apply or persist it.” `proposal` here is the **intent input** for `propose`, not a file this action writes.

```json
{"tool":"agentkit_bookkeeping","params":{"action":"propose","options":{"input":"/private/tmp/agentkit-consumer/extraction.json","catalog":"/private/tmp/agentkit-consumer/catalog.json","proposal":"/private/tmp/agentkit-consumer/intent.json"}}}
```

Prompts: “Is authoritative validation/readback available? Report the absent trusted documents policy; do not fake completion.” The following calls illustrate schema only. **Do not run them expecting success in the current wrapper**: `documents` is absent, authoritative validate/verify positives remain unqualified. `proposal` for `validate` means an existing complete proposal; `manifest` for `verify` means an existing receipt.

```json
{"tool":"agentkit_bookkeeping","params":{"action":"validate","options":{"proposal":"/private/tmp/agentkit-consumer/proposal.json","input":"/private/tmp/agentkit-consumer/extraction.json","catalog":"/private/tmp/agentkit-consumer/catalog.json"}}}
```

```json
{"tool":"agentkit_bookkeeping","params":{"action":"verify","options":{"manifest":"/private/tmp/agentkit-consumer/bookkeeping-receipt.json","input":"/private/tmp/agentkit-consumer/extraction.json","catalog":"/private/tmp/agentkit-consumer/catalog.json"}}}
```

## Bounded metrics

Prompt: “Extract only allowlisted metrics from this owner-selected saved-Pi v3 session; do not dump raw content, discover parents or infer prices/acceptance.”

```json
{"tool":"agentkit_metrics","params":{"action":"extract","options":{"input":"/private/tmp/agentkit-consumer/session.jsonl"}}}
```

Prompt: “Compare the supplied supported metrics reports, retaining required-null noncomparability, coverage and interval-union semantics.”

```json
{"tool":"agentkit_metrics","params":{"action":"compare","options":{"left":"/private/tmp/agentkit-consumer/metrics-left.json","right":"/private/tmp/agentkit-consumer/metrics-right.json"}}}
```

For other rows, consult the actual registered schema and permitted CLI action `--help` / root `--opencli`, rather than a duplicated full schema here. No `output-root`, `cache-root`, `allow-write`, `approval`, provider or arbitrary module/root selector belongs in wrapper parameters. Interpret outcomes via [SKILL.md](../SKILL.md); no example grants authority or qualifies a live host.
