# Closed read-only Pi tools

`index.ts` uses the current **Pi 1.7.0 / telemetry 0.5.1-r1** `ExtensionAPI.registerTool` contract. The canonical package manifest explicitly lists `./index.ts`; no skill is declared or created. Existing CLI/dependencies remain unchanged.

## Loading is not activation or authority

All seven names use **`exposure: "direct"`, `defaultActive: false`**:

| Tool | Closed actions |
| --- | --- |
| `agentkit_occurrence` | `resolve`, `list`, `compare` |
| `agentkit_workspace` | `verify`, `diff` |
| `agentkit_runtime` | `check`, `locate`, `attest` |
| `agentkit_evidence` | `verify`, `compare-code` |
| `agentkit_delivery` | `check`, `verify` |
| `agentkit_bookkeeping` | `propose`, `validate`, `verify` |
| `agentkit_metrics` | `extract`, `summarize`, `compare` |

Each parameter schema is a strict action-specific union of `{ action, options }`; `options` uses that action's required/optional `COMMANDS` names and read-only common options. `additionalProperties: false` applies at both levels, and execution revalidates after Pi tool hooks. `workspace create`, `evidence pack`, `delivery prepare/commit`, and `bookkeeping apply` are absent and refused. **`output-root`, `cache-root`, `allow-write`, and `approval` are always forbidden**, even for otherwise read-only actions. There are no shell, provider, adapter, arbitrary-module or caller-root parameters.

The `.ai/pi-agent-kit.ts` link points to canonical `index.ts`; `.ai/portable-agent-kit` and `.ai/tools` are preserved. `.ai` alone is not auto-discovery. An owner-selected invocation can explicitly load and activate only named tools:

```sh
# Run only after the owner reviews this consumer and selects these exact tools.
# --approve grants project-resource trust for this invocation, not filesystem authority.
pi --no-extensions --no-mcp --no-skills --no-context-files --no-builtin-tools \
  -e /absolute/consumer/.ai/pi-agent-kit.ts \
  --tools agentkit_occurrence,agentkit_metrics --approve --offline
```

This is invocation guidance, **not a settings/profile mutation performed by this package**. Inactive `codemode`/`deferred` exposure is not used as denial. Tool annotations are hints, not enforcement. This extension does not activate itself, register a loader tool, install an approval adapter, or modify global active tools.

## Actual data-read boundary

1. A trusted `ExtensionToolContext` with `isProjectTrusted() === true` is required. Missing trust/root capability refuses execution. Canonical `ctx.cwd` is the only default data root, and `/` is forbidden. **Cwd and project trust themselves are not filesystem confinement**.
2. Optional extra roots come only from a separately reviewed **trusted host-code** call to `createReadonlyExtension({extraRoots: [...]})`, at most eight fixed canonical roots. No environment/project config file or LLM parameter supplies them. No extra roots are generated for a real consumer here.
3. Top-level paths are checked before touching outside metadata. The private worker preflights indirect workspace roots/repositories/dependencies, runtime candidates/native companions, evidence code repositories, delivery receipt roots/task/candidate files, and bookkeeping publication/proposal/journal/document paths. Opaque historical paths, URLs and semantic references are not dereferenced.
4. Input documents are bounded snapshots. The algorithm receives the preflight bytes, not a modified manifest introducing new reads, and changed live input identity fails closed. Every algorithm `node:fs/promises` read is guarded. Static package schemas are separately allowed for validation; they do **not** grant permission to supply code/schema files as outside-root data.
5. The macOS subprocess sandbox supplies the independent OS boundary, including Git's hidden reads. No unrestricted or blanket Node child-process fallback exists.

The worker invokes the reviewed fixed common `runCLI` with its default `emptyAdapters`. Trusted code/dependency loading is separate from data selection. Package code is readable only by the fixed Node process; Git cannot use the package code subtree as an alternate data grant. Both processes can read only the explicitly listed minimal system-runtime paths and approved consumer data roots, plus fixed executable/device paths. Manifest-selected source/repository roots must still be approved **data** roots, not these runtime grants.

### Exact sandbox exceptions and limits

**Persistent filesystem writes and all network access are denied.** The sole device write/open exception is the fixed canonical root-owned **`/dev/null` character device**, verified before profile use. This exception permits Git's existing null configuration sentinel to open `O_RDWR`; it does not permit file creation, repository publication, ref/index/lock writes, other devices or user-file writes. It was separately authorized after an unchanged-profile diagnostic identified Git exit 128 at that sentinel.

The only subprocess execution is the fixed Node worker launching **`/Library/Developer/CommandLineTools/usr/bin/git`**. No shell or further Git child executable is granted. Fixed Node may signal **only its own children**; tracked fixed-Git handles receive SIGTERM and, if still open after **1000ms**, SIGKILL. Close events are awaited before normal worker completion. An actual installed-Pi abort regression verifies this cooperative path using an owned synthetic waiting Git child.

**Abrupt external SIGKILL, host death or a kernel/process failure can bypass the worker handler. Unconditional descendant cleanup is not claimed.** Actual Pi `execCommand` kills only its direct child; it does not provide a process-group cleanup guarantee. A killed/truncated/aborted worker is unavailable, never success or verified quiescence. Do not retry a restricted call or claim external cleanup without exact process evidence.

Git uses an alias-free local `.git` directory and bounded controls (**10,000 entries; 65,536 bytes per routing/configuration file**). The wrapper discovers the nearest ancestor only while it remains inside an approved data root, then explicitly binds Git's directory/worktree; outside-root ancestors are never consulted. This preserves available ancestor ignore/source policy within the approved scope. When no approved Git directory is found, the result explicitly marks outside-root repository/ignore policy as unqualified; it does not claim global absence. Group-specific explicit repository-root checks remain unchanged. External gitdir files/linked worktrees, commondir, alternates (even local alternates), HTTP alternates, grafts and shallow routing are deliberately unsupported. Local Git configuration uses a closed simple-key grammar; include/includeIf, filters, credentials, diff drivers, aliases, partial-clone and unknown configuration are denied. Configuration bytes are checked again before each fixed Git call. These limitations are wrapper policy, not new CLI group behavior. Inputs changed by another filesystem writer or abrupt process death are not an authenticated/atomic source cohort; OS confinement and source selection remain distinct claims.

Current platform route: **macOS `sandbox-exec`, Node major 24**, exact canonical executable presence and no `NODE_OPTIONS`, `NODE_PATH`, `DYLD_*` or `LD_*` injection environment. Unavailable platforms/executables fail closed. `sandbox-exec` is deprecated; its rules are Apple-private interfaces and may change. A future OS needs a separately reviewed/tested confinement adapter, not an unrestricted fallback or mandatory profile change.

## Results, bounds and remaining domain gates

One redacted bounded DTO is shared by `content`, `details`, and `structuredContent`, with `outputSchema`. Result identity, version, outcome, diagnostic/provenance arrays and exit mapping are checked. A completed **`mismatch` is not a tool error**; `denied` and `unavailable` set `isError: true`.

- Tool output: at most **51,200 bytes (50KiB)**; no persisted full-output artifact. Caller `max-bytes` is limited to **1024–51,200**. Text/JSON rendering preserves one structured DTO.
- Per-input default: **16MiB**; maximum **64MiB**. Preflight aggregate: **64MiB / 10,000 documents**. Existing CLI group-specific stream/member bounds remain unchanged.
- Pi-supported worker timeout: **15,000ms**, caller/framework abort signal passed to `pi.exec`, combined process output bound **55,296 bytes**. No Promise-race fake cancellation is used.
- Strings are bounded to **8192 characters** in parameter schemas. Paths remain ordinary canonical data paths; data symlink aliases and leading `@` pseudo-paths are not accepted.

**Seven tool registrations / eighteen schemas do not mean eighteen universally functional or accepted domain operations.** Positive synthetic wrapper/worker tests cover occurrence resolve/list/compare, workspace verify/diff, evidence verify/compare-code, delivery check, bookkeeping propose and metrics extract/summarize/compare. Delivery receipt verification has a schema/dispatch path but is not newly qualified by a positive wrapper receipt test. Runtime retains the CLI's exact pinned native-capture support; no synthetic runtime provider is supplied here, and arbitrary captures/build proof remain unavailable. Bookkeeping propose is **unvalidated**, while validate/verify require the absent authoritative documents provider. Semantic resolution, source/cohort authentication, ancestry/build proof, durability/sensitive policy, billing and 84-case acceptance remain unqualified. No host mutation/authority adapter is loaded or created.

## Validation: distinguish real loader from synthetic fixtures

Use an explicit installed host path; tests do not infer the former source repository or install packages:

```sh
export AGENTKIT_PI_HOST=/absolute/current/installed/@earendil-works/pi-coding-agent
KIT=/Users/I525584/Hobby/skills/extensions/portable-agent-kit
node --test "$KIT/pi/test/wrapper.test.mjs" "$KIT/pi/test/children.test.mjs"
node "$KIT/pi/test/cli-loader-smoke.mjs"
node "$KIT/pi/test/abort-smoke.mjs"
node "$KIT/pi/test/sandbox-boundaries.mjs"
node "$KIT/pi/test/example-smoke.mjs"
```

`wrapper.test.mjs` uses the actual installed extension loader, but its direct handler calls have explicitly **synthetic `ExtensionToolContext` fixtures**. Its schema compiler is the already-installed package-local Ajv. `children.test.mjs` uses synthetic process handles for escalation/idempotency; those are not OS cleanup evidence.

`cli-loader-smoke.mjs` runs the **actual current installed Pi CLI** via a disposable invocation-only `pi` link with explicit `-e`, isolated agent directory, offline/trusted temporary consumer and no model API call. It verifies seven registered/inactive direct names, actual schemas, and an explicit two-name allowlist exposing only those two tools. No actual user settings, profiles or global permissions are modified. Pi's print-mode extension console output is captured from stderr as well as stdout.

`abort-smoke.mjs` uses actual installed `execCommand` signaling, with only a readiness observer on its real subprocess stdout; it checks the spawned Git close marker and exact PID disappearance. `sandbox-boundaries.mjs` tests actual OS persistent-write/network/outside-root denial using owned fixtures. Diagnostic smoke helpers are not extension entries and are never caller-selected. The initial Git diagnostic's failure and subsequent owner-approved null-device exception are recorded separately from final passing checks.

## Least-privilege definition example: not deployed

`examples/readonly-agent.md` is a **disabled standalone example**, with a plain closed seven-name `tools` allowlist, no builtin tools, skills, ordinary extensions or child delegation, and only the explicit reviewed canonical extension entry. It does not add `permission:` because Herdsman preserves that mapping but does not enforce it. Mandatory role communication remains independent.

`examples/readonly-agent.schema.json` checks the documented least-privilege frontmatter subset. That validation is **not actual Herdsman profile discovery, deployment or live permission qualification**. The human must choose the consuming sessions, canonical global/project/private definition scope, selected tool subset, trusted fixed extra roots (if any), and enablement before deployment. No profile is automatically copied, enabled or changed. A workflow skill remains a later acceptance-dependent phase under `.agents/skills/`, not root `skills/`.

## Authoritative materials read for this implementation

Current runtime: `/Users/I525584/.local/share/pi-session-telemetry/hosts/pi-1.7.0-herdsman-0.57.0-telemetry-0.5.1-r1/release/node_modules/@earendil-works/pi-coding-agent`.

Fully read relevant current docs: `docs/extensions.md`, `docs/skills.md`, `docs/packages.md`, `docs/security.md`, `docs/configuration.md`, `docs/settings.md`, `docs/containerization.md`, `docs/cli.md`, `docs/sdk.md`, `dist/core/extensions/types.d.ts`; examples `hello.ts`, `permission-gate.ts`, `truncated-tool.ts`, SDK `06-extensions.ts`. Actual `dist/core/exec.js` was read to verify its direct-child cancellation limit, not infer a process-tree guarantee. Herdsman canonical schema and definition/customizing guides were read in full. Local sandbox man pages and relevant Apple `dyld-support.sb`/system rules grounded the bounded startup diagnosis; no broad system-profile import was used.
