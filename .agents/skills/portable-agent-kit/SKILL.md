---
name: portable-agent-kit
description: Select the approved read-only agent-kit tool for occurrence/task selection, workspace verification, runtime qualification, evidence review, review delivery checks, bookkeeping proposals or verification, and saved-Pi metrics. Use for “which agent-kit tool when”, resolving a scenario step, comparing committed evidence, checking a delivery receipt, or interpreting bounded agent reports. Does not grant tool access, data authority, publication, or live acceptance.
---

# Portable agent-kit: which tool when

Use the registered Pi tool **only if available and allowed in this session**. The seven tools are default-inactive `direct` tools: loading, activation, annotations and this skill are **not permission**. Do not activate tools, change profiles/settings, install providers, or grant authority from these instructions.

## Before choosing a call

1. Confirm the user-authorized task, exact tool/action, consumer cwd, approved input selection and nonsensitive scope. Missing authority is an explicit blocker, not a fake success.
2. Use actual registered schemas for `{action, options}`. There are **7 tool names / 18 read-only actions** below; no caller-selected provider, module, shell or root option exists. `output-root`, `cache-root`, `allow-write` and `approval` are forbidden in the wrapper. Creation, packing, preparing, committing, applying, recovery and persisted reports/cache are outside this skill.
3. Data must use ordinary canonical paths with no symlink component, including indirect manifest paths. On macOS use `/private/tmp/...`, not `/tmp/...`. Reviewed trusted-code links are separate: they do not authorize user-data aliases or code files as data.
4. Canonical trusted `ctx.cwd` is the only default data root; `/` is forbidden. A needed root outside cwd requires **owner-approved fixed trusted host-code policy**, not an LLM parameter, environment flag, cwd trick or invented adapter. Project trust alone is not confinement.
5. Stop on stale source/HEAD/preimage/identity, ambiguous cohort or the **first proxy restriction** (including 402/DAILY_CAP_EXCEEDED). No retry, repair, broadened root, alternate provider or denied-wrapper CLI bypass. Preserve the safe diagnostic and ask the responsible owner for the specific missing authority/evidence. Aborted, killed or truncated execution is not success or verified cleanup.

## Decision matrix

Every row uses the same result contract: **0 = scoped success/equality; 1 = completed mismatch/difference/required noncomparability; 2 = invalid/unavailable/denied**. Pi tools return an envelope, not a shell exit status: `success` maps to 0, `mismatch` to 1 (not `isError`), `unavailable`/`denied` to 2 (`isError: true`). Inspect diagnostics, provenance, nulls and limitations, not just the number. A 0 never promotes Product/source acceptance.

Preconditions apply **in addition to** the five checks above. See [domain gates and qualification](references/gates.md) before claiming proof; see [schema-valid call examples](references/examples.md) before constructing a call.

| Situation | Tool | Action | Preconditions | Interpret 0 / 1 / 2 |
| --- | --- | --- | --- | --- |
| Select the exact task occurrence for a scenario step | `agentkit_occurrence` | `resolve` | Supported extraction/catalog; full pinned committed source; exact scenario ID and zero-based step index | 0 joined identity; 1 identity/hash mismatch; 2 unsupported/ambiguous/missing proof |
| Inventory specified/in-progress mappings | `agentkit_occurrence` | `list` | Complete supported inventory/catalog and pinned committed source | 0 scoped counts; 1 identity/hash mismatch; 2 incomplete/unsupported |
| Compare extraction snapshots without reconciling policy | `agentkit_occurrence` | `compare` | Two supported extractions with consistent snapshot identities | 0 equal; 1 recorded differences; 2 inconsistent/unsupported |
| Verify an existing isolated workspace | `agentkit_workspace` | `verify` | Workspace manifest; approved indirect root/repo/dependencies; committed blobs/modes | 0 verified allowlist; 1 stale/missing/extra bytes; 2 unsafe/unreadable |
| Compare two verified workspace descriptions | `agentkit_workspace` | `diff` | Two complete workspace manifests and their approved roots | 0 normalized equality; 1 differences/mismatches; 2 invalid/unsafe |
| Check an explicitly supplied runtime | `agentkit_runtime` | `check` | Exact supported pinned native capture and root; arbitrary manifests need absent host capability | 0 limited declared checks; 1 identity differences; 2 missing capability/files |
| Find one matching runtime among explicit candidates | `agentkit_runtime` | `locate` | Supported locator input; all indirect roots approved; exactly one supported match | 0 one limited match; 1 check mismatch where reported; 2 absent/ambiguous/unsupported |
| Report runtime attestation on stdout only | `agentkit_runtime` | `attest` | Supported capture/root; strong build proof needs independent trusted runtime authority | 0 weak declared proof only; 1 contradictory proof; 2 required proof unavailable |
| Review an existing evidence bundle | `agentkit_evidence` | `verify` | Supported evidence wrapper/root and exact artifact allowlist; applicable sensitive policy | 0 bytes/modes/allowlist; 1 stale/missing/extra; 2 unsafe or required proof unavailable |
| Compare committed code, separately from prose | `agentkit_evidence` | `compare-code` | Two supported code wrappers; local committed blob/mode proof | 0 code equal (check separate prose flag); 1 code/claim differences; 2 missing proof |
| Check reviewed delivery candidates before publication | `agentkit_delivery` | `check` | Task plus candidate; exactly two committed regular paths; explicit full base/current HEAD; bounded preservation | 0 exact patch/scope check; 1 base/preimage/patch mismatch; 2 unsafe/incomplete proof |
| Review an existing committed delivery receipt | `agentkit_delivery` | `verify` | Supported complete receipt; approved indirect task/candidate/prepared roots and repo; committed/preservation readback | 0 receipt checks only; 1 false/stale receipt; 2 unavailable/incomplete proof |
| Draft bookkeeping changes without applying them | `agentkit_bookkeeping` | `propose` | Supported extraction/catalog and explicit intent; nonsensitive exact images; approved publication root metadata | 0 **unvalidated** proposal; 1 reported mismatch; 2 unsupported/unsafe |
| Validate a bookkeeping proposal against authoritative policy | `agentkit_bookkeeping` | `validate` | Exact proposal/live preimages plus trusted actual `documents` schemas/policy (**absent in wrapper**) | 0 authoritative checks if supplied elsewhere; 1 candidate/preimage mismatch; 2 missing provider |
| Verify a bookkeeping receipt and both current documents | `agentkit_bookkeeping` | `verify` | Exact receipt/journal/images plus trusted actual `documents` contract (**absent in wrapper**) | 0 scoped readback if supplied elsewhere; 1 partial/false pair; 2 missing provider |
| Extract allowlisted metrics from a supplied saved-Pi session | `agentkit_metrics` | `extract` | Bounded supported session-v3 JSONL; approved cohort; copied ancestry needs absent verified origin capability | 0 projection only; 1 reported noncomparability; 2 malformed/unsupported ancestry |
| Summarize an existing metrics projection | `agentkit_metrics` | `summarize` | Validated metrics wrapper; compatible definitions and identities | 0 bounded descriptive report; 1 required unknown/conflict; 2 invalid/unavailable |
| Compare bounded metrics reports | `agentkit_metrics` | `compare` | Two supported projections; explicit coverage and required measures | 0 known equality; 1 differences or required null/noncomparability; 2 invalid/unavailable |

## CLI only when independently permitted

Prefer registered allowed Pi tools. If no usable tool is exposed, CLI is possible **only when this agent actually has Bash/process permission, user authorization and every applicable domain/root/sensitive gate**. Absence of Bash is a blocker. A wrapper denial/restriction must not be bypassed through CLI; the CLI is not the confined Pi worker.

For permitted read-only discovery, invoke Node with the reviewed canonical `../../../extensions/portable-agent-kit/cli/agent-kit` (relative to this skill directory), root `--help` or `--opencli`, then `<group> <action> --help`. These describe all **23 CLI actions**, not permission to use the five omitted mutators or persistence flags. Consult the actual registered schema for wrapper calls; do not paste CLI flags into tool parameters. No command in this skill assumes a shell is available.

## Return only what the evidence proves

Report exact tool/action, approved input identities, outcome/diagnostics, bounded provenance and unresolved gates. Keep source execution, helper qualification, native-runtime qualification, callback receipt, full scenario/complete deliverable and live acceptance separate. Preserve unknown/null outcomes. Never claim delivery from dirty bytes, authoritative bookkeeping from an unvalidated proposal, billing from estimates, or authentic source selection from hashes.

Output is redacted and at most **51,200 bytes**, with no persisted full-output artifact. Default input bound is **16MiB**, maximum **64MiB**; worker timeout is **15,000ms**. An incomplete/truncated DTO is not a full reusable proposal or proof. Do not dump raw sessions, candidate images or secrets to compensate. See [the existing wrapper contract](../../../extensions/portable-agent-kit/pi/README.md) for aggregate/Git/OS/cleanup limits and [the package README](../../../extensions/portable-agent-kit/README.md) for explicit loading; links alone do not auto-load anything.
