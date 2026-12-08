# Host implementation validation and review handoff

## Current deterministic expiry-test correction — validation handoff

Read the actual independent failed log `/private/tmp/agentkit-host-postfix-independent-hOk06H/host-tests.log` in full and the supplied `result:validate-agent-kit-host-bind#2`/`result:review-agent-kit-host-bind#2` handoffs. The independent run remains recorded as **56/57, exit 1**; all 12 release regressions passed and their static rereview was approved. The failed evidence is not overwritten, deleted or represented as a passing run.

**Diagnosis:** the old `expired token and expired held lease deny publication but allow own release` test minted a fresh approval with `ttlMs:20`, then assumed asynchronous canonical-path checks, exclusive lock creation/fsync/readback and acquisition's own lease check would complete before the deadline. The actual failure occurred in that second acquisition's internal `assertHeld → tokenState` at the initial deadline guard, **before** the test reached its second `delay(30)`. Source inspection shows the request/session/token binding and acquired state are unchanged on that path; expiry is the changing guard predicate. This establishes an unsafe real-elapsed-time setup assumption and the observed fail-closed acquisition path, not a production expiry defect. The log does not record raw monotonic readings or scheduler/I/O attribution: the exact elapsed value and a specific load/latency cause remain unmeasured, not proven.

Only `host/test/host.test.mjs` and this document changed in this correction. Production files, TTL policy and timeout values remain unchanged; no production clock injection, expiry relaxation, retry-to-green of the failed unchanged baseline, or general clock-provider API was added.

Replacement identity (one test replacing one, total stays 57):

`controlled monotonic expiry: exact token/held-lease boundaries deny publication and permit own release`

The official Node `t.mock.method(performance, 'now', ...)` controls the actual shared `node:perf_hooks` object used by unchanged production code. It is scoped to this sequential test in its isolated test process, explicitly restored in `finally`, and restoration is asserted by function identity. Controlled time only advances: no sleeps or real-time setup budget. The policy remains **20ms**.

- Two tokens minted at controlled time **1000**: acquisition/held assertion succeeds at **1019** (deadline−1); the unused token's pre-acquisition attempt denies at **1020** (exact deadline), with no lock record left.
- A new lease minted/acquired with time frozen at **2000**: its exact bound request asserts at **2019**, both public lease assertions deny at **2020**, and its own release still succeeds.
- Existing `withMutation` acquires and asserts at **3000**; its deterministic fresh-check boundary advances to **3020**. Publication is denied at the exact deadline, the callback is never invoked, own cleanup succeeds, and no publication target exists.

Author-observed validation completed with exit 0:

```sh
# Three planned bounded executions of the replacement case, not retries of
# the old failed baseline; each matched test passed once, none failed.
for n in 1 2 3; do
  node --test --test-reporter=tap --test-name-pattern='^controlled monotonic expiry:' \
    /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/test/host.test.mjs
done
node --test --test-reporter=tap /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/test/*.test.mjs
# node --check for each of the six host modules and four test modules
```

The full changed-version run passed **57/57**, zero failed/cancelled/skipped/todo, including all **12 unchanged deterministic release regressions** and three unchanged disposable native-Git integration cases. **10/10 syntax checks** passed. Filtered runs passed **1/1 each, three planned runs**; those are repeated executions of one case, not extra acceptance IDs. Existing dialog-timeout tests retain their original native timers; this correction makes the expiry boundary test deterministic, not a global test-runner clock policy.

Evidence: `/private/tmp/agentkit-expiry-test-fix-6zhKlC/` contains `controlled-{1,2,3}.log`, `host-tests.log`, `syntax.log`, fresh `before.json`, final `after.json`, and `preservation.json`. Fresh endpoint comparison found **675/677 package files byte-identical**, exactly the authorized test/document changed, zero additions/removals. All six production host modules and the release regression file are unchanged. Both repositories' HEAD/raw HEAD/index/status endpoints matched; 8 local Markdown targets existed and all 12 host files passed whitespace/newline checks. Each of the 12 release regression names executed/passed exactly once; no disposable fixture paths remained. The prior failed-run directory and all **24 evidence files** are hash-pinned and verified byte-identical. All live-authority and deployment gates remain unchanged; this is author verification ready for independent changed-version validation, not acceptance closure.

## Historical release-race correction — before independent expiry-test failure

The supplied review `result:review-agent-kit-host-bind#1` identified duplicate concurrent releases that could unlink a subsequent cooperating owner's record. The supplied independent baseline `result:validate-agent-kit-host-bind#1` passed the original 45 tests but explicitly left that race unresolved. These handoffs were read and reused; no closure or live acceptance is inferred from them.

Scoped correction:

- `host/lease.mjs`: synchronously claim a private one-shot `releasing` owner before the first await. Only its designated cleanup can perform the internal ownership check; ordinary assertions, including those already in flight, and overlapping/sequential repeat releases deny. Release success or failure permanently consumes the lease before descriptor close.
- `host/tui.mjs`: synchronously claim the caller's release state too, reject duplicate callers outside the cleanup/finally block, and reject releasing/deleted lease state in ordinary assertions. A duplicate cannot remove the primary cleanup's in-flight caller state.
- New `host/test/release.test.mjs`: **12 deterministic regressions**. Promise/syscall barriers cover coordinator and TUI concurrent release, actual unlink followed by cooperating new-owner reacquisition before the first cleanup completes, and in-flight assertion denial. Failure/replacement/revocation cases assert no reusable lease, one unlink attempt only, retained foreign/failed records and exact frozen primary/readback facts. Mocks are confined to the isolated test process and restored; no production injection API or sleep-based race scheduling was added.
- `host/README.md` and this file document the corrected one-shot release contract and validation. No package README, manifest, wrapper, CLI, skill or configuration change in this correction.

Current author-observed validation: **57/57 host tests passed**, zero failed/skipped/cancelled/todo; **10/10 ESM syntax checks** passed, all command exits 0. This reran the complete unchanged native Git disposable integration tests as well as all earlier host cases and the 12 new regressions. Exact invocation:

```sh
node --test /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/test/*.test.mjs
for f in /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/*.mjs \
         /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/test/*.mjs; do
  node --check "$f" || exit
done
```

Evidence directory: `/private/tmp/agentkit-release-fix-Q0zxXT/`; `host-tests.log` records the full 57-test run. `before.json` is the fresh pre-correction package/repository snapshot; `preservation.json` and `after.json` record the final scoped comparison.

Fresh preservation: **672/676 existing package files byte-identical**; only `host/{lease,tui}.mjs` and `host/{README,VALIDATION}.md` changed, one new `host/test/release.test.mjs`, zero removals. The original preimplementation baseline remains **664/665 identical**, only the historical authorized package README differs (unchanged during this correction). Both repositories' HEAD/raw HEAD/index hashes and outside-scope statuses matched correction endpoints. All 12 host files passed whitespace/final-newline checks; 8 local Markdown path targets existed (fragment anchors not checked). No new release fixtures remained. These are endpoint/author checks, not continuous monitoring or independent validation. All live-authority, private-namespace, filesystem and external domain-policy gates below remain unchanged. This is a correction ready for rereview/independent validation, not review closure or deployment.

## Historical original implementation result — before release correction

Author-observed focused checks passed: **45/45 tests**, zero failed/skipped/cancelled; **9/9 ESM syntax checks**, command exit 0. This is library implementation evidence, **not independent review, authentic human UI acceptance, full-domain acceptance or deployment**. Actual-human production authority remains gated on a separately reviewed gateway and explicit host policy.

Changed scope:

- New `host/{index,policy,lease,tui,git,durability}.mjs`.
- New `host/test/{host,races,delivery-integration}.test.mjs`.
- New `host/{README,VALIDATION}.md`.
- Authorized package `README.md`: explicit library entrypoint/export guidance and accurate unavailable-live-authority statement.
- No package manifest change: direct ESM entrypoint needs no export map or Pi extension registration. Existing consumer package link already exposes the entrypoint; no new link was needed.

## Historical original exact checks

Current runtime: `node --version` observed `v24.14.1`.

```sh
node --test /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/test/*.test.mjs
for f in /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/*.mjs \
         /Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/test/*.mjs; do
  node --check "$f" || exit
done
```

Final test log: `/private/tmp/agentkit-host-validation-2bw6EN/host-tests-final.log`.

- **45 tests passed**, zero failures/skips/cancellations, exit 0.
- Six library modules and three test modules syntax-checked, all exit 0.
- Scoped whitespace/final-newline checks passed for all 11 new host files. Local Markdown link checks passed for the package README and both host documents.
- Three native delivery integration tests use the existing disposable Git fixture: successful exact CAS/readback, external read-only reconciliation failure after actual publication, and release failure after actual publication. They verify one callback, actual HEAD movement/parent, factual receipt retention and appropriate denial without retry/rollback.
- Remaining tests cover TUI gateway absence and verification timeout, RPC/print/JSON/unknown modes, exact boolean human-answer contract, stable UI/session/request binding, escaped full request/coordination prompt and bounds, opaque tokens, replay/concurrent consumption, expired tokens/leases, noncooperative UI timeout/cancel, terminal proxy stopping, roots/symlinks/purpose/operation refusal, private/exclusive records, cross-process contention, changed root/record inode and own release, frozen receipt/error preservation, exact Git callback/proof/policy gates, missing providers, filesystem type gates, owned fsync fixture/readback/cleanup, qualification cancellation and root replacement.
- UI/gateway callbacks are explicitly synthetic. The native fixture tests do not authenticate a live human; external reconciliation callbacks do not establish a live read-only host policy.

Intermediate complete run before the final escaping regression also passed **44/44**; the earlier focused host file passed **33/33**. These are not additional distinct acceptance counts. The final 45-test set was the historical pre-correction result, superseded by the 57-test correction run above.

## Historical original preservation

Before edits, a SHA-256 baseline covered **665 existing package regular files**, including local dependencies. Final comparison observed **664 byte-identical**, exactly the authorized package `README.md` changed, **zero baseline files missing**. Evidence:

- `/private/tmp/agentkit-host-baseline.json`
- `/private/tmp/agentkit-host-validation-2bw6EN/preservation.json`

This verifies preservation of all existing CLI, read-only wrapper, manifest and dependency bytes inside the package. Existing canonical skill content is outside that hash baseline and was not edited; no fresh independent skill rehash is claimed. Repository HEAD/raw-index preservation was not independently baselined in this assignment, so no independent pre/post hash claim is made. No staging, commit/push, profiles/settings, current-repository JSON/index edits, installation, network, codemode or real repository lock/publication occurred. All filesystem/Git mutation checks were owned disposable fixtures; test teardown removed them. Logs/preservation evidence remain at the explicit temporary paths above.

Observed consumer access:

`realpath(.ai/portable-agent-kit/host/index.mjs)` resolved to `/Users/I525584/Hobby/skills/extensions/portable-agent-kit/host/index.mjs`. This is library access, not Pi auto-discovery or activation.

## Material inspected

Current installed Pi package root:

`/Users/I525584/.local/share/pi-session-telemetry/hosts/pi-1.7.0-herdsman-0.57.0-telemetry-0.5.1-r1/release/node_modules/@earendil-works/pi-coding-agent`

- Full current `docs/extensions.md`, `docs/security.md`, `docs/rpc-extension-ui.md` (all continuation pages), plus full `examples/extensions/timed-confirm.ts`.
- Actual `dist/core/extensions/types.d.ts` dialog API, `dist/core/extensions/runner.js` UI wrapping/mode/hasUI/current-context getters, and `dist/modes/interactive/interactive-mode.js` native `showExtensionSelector`/`showExtensionConfirm` implementation. Selector cancellation resolves undefined; confirm accepts only selected `Yes`. Runner `hasUI` only indicates a non-no-op UI context; it is not human/owner/host attestation.
- Target root guidance `APPEND_SYSTEM.md`, `system.md`, `REVIEW.md`; target guidance discovery found no applicable target/parent AGENTS/CLAUDE file in this target tree. `REVIEW.md` was read as review criteria, not a claim that this implementation is independently reviewed.
- Existing package README/manifest, `pi/policy.mjs` root/read-only contracts, CLI common core/adapters/manifests, bookkeeping document-contract validation, delivery group/core Git CAS/readback, and existing disposable group fixture helpers. No example document policy was copied into production.
- Supplied review/validation/CLI/discovery handoffs: historical closures reused as evidence, not reenacted or promoted into this phase's live acceptance.

## Review focus and remaining gates

Read [README.md](README.md) for the complete capability inventory, API, private-namespace limitations and ordered owner inputs before live use.

Highest-risk review boundaries:

1. Missing reviewed actual-human TUI gateway must remain unavailable; `mode:tui`, `hasUI` or affirmative JSON alone cannot authorize. No tool registration/activation was added.
2. Trust must originate in reviewed host code, not model-selected modules/JSON/provider locators. Full operation and lock mutation scope is displayed; private tokens remain exact-bound and single use.
3. Canonical lock root must be explicitly shared across all cooperating writers. Mode-0700 ownership and inode/content checks do not exclude hostile same-UID/privileged writers or ancestor replacement. Node lacks inode-conditional unlink; live namespace/root-parent trust and exclusion of independent writers are required. No stale cleanup/retry/steal exists.
4. Existing group-owned publication/readback and frozen factual receipt transport are reused; no duplicate Git publication logic, invented receipt, signing/hooks bypass or rollback is supplied.
5. Durability provider scope is one explicitly supported, qualified root/device/filesystem and actual syscall/readback evidence, not global/power-loss durability. Live filesystem policy/qualification remains absent.
6. Authoritative extraction/catalog schemas and allowed-delta/history/selection policy remain external and absent; no normative extraction schema was invented. Sensitive/build/ancestry/semantic/harness/source authority remains gated, and local terminal stopping is not authenticated harness control.

**Owner inputs required before live use:** reviewed actual-human gateway; selected consumer/context/signal and deployment scope; closed operations/read/mutation roots; canonical shared private lock root and competing-writer/root-parent trust evidence; validated authoritative document policy where needed; supported filesystem policy/approved qualification; explicit Git repository/ref/old-HEAD/identity/no-hooks/no-signing/reconcile policy; any required domain/harness providers; separate review, independent validation and live activation authorization. None is silently inferred from the tests or historical handoffs.
