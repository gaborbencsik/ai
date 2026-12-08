# Portable agent-kit

Reusable **Node 24 ESM CLI plus closed read-only Pi wrapper**, API/package version `1.0.0`. `index.ts` and the explicit `pi.extensions` manifest register seven default-inactive tools. A separately authorized [usage skill](../../.agents/skills/portable-agent-kit/SKILL.md) selects which read-only tool to use; explicit `pi.skills` names that canonical directory outside this local package. No installation, network, live host authority, live profile or runtime configuration change is supplied. The separately scoped [host adapter library](host/README.md) exports `host/index.mjs` functions only, with actual-human TUI authority unavailable until a reviewed host gateway and explicit policy are supplied; importing it registers/enables nothing. `extensions/` is the authorized shared package location; the name/location is not automatic loading or permission. See [read-only Pi integration](pi/README.md) for the tested macOS boundary, explicit activation, limits and unqualified domain gates.

Canonical local package: `/Users/I525584/Hobby/skills/extensions/portable-agent-kit/`.

Current consumer links:

- `/Users/I525584/Projects/omnichannel-content/.ai/tools` → canonical `cli/`.
- `/Users/I525584/Projects/omnichannel-content/.ai/portable-agent-kit` → canonical package.
- `/Users/I525584/Projects/omnichannel-content/.ai/pi-agent-kit.ts` → canonical `index.ts` (explicit `pi -e` only; `.ai` is not auto-discovered).
- `/Users/I525584/Projects/omnichannel-content/.ai/skills/portable-agent-kit` → canonical `/Users/I525584/Hobby/skills/.agents/skills/portable-agent-kit/` (explicit skill loading only).

Load the **local package directory** with `pi -e /Users/I525584/Hobby/skills/extensions/portable-agent-kit` to discover its explicit extension and canonical usage skill. Loading only `-e .ai/pi-agent-kit.ts` does not read the package manifest; pair it with `--skill /Users/I525584/Hobby/skills/.agents/skills/portable-agent-kit` (or the inspected consumer skill link). These are invocation-only routes, not permission, automatic activation or settings/profile changes. In this installed Pi, explicit package resources and `--skill` remain discoverable with `--no-skills`, which disables incidental discovery. Do not invoke `/skill:portable-agent-kit` as a discovery smoke: it expands instructions into a model prompt.

The relative manifest path is explicit, not a traversal glob. It works for this reviewed **local repository layout**; a standalone package copy/npm tarball does not carry an outside-package skill. Do not claim skill portability from CLI portability, copy a duplicate canonical skill into the package, or install anything to compensate. An owner-selected alternate layout needs an explicit reviewed `--skill` path.

Focused checks (set `AGENTKIT_PI_HOST` to the explicit current installed Pi package first):

```sh
SKILL=/Users/I525584/Hobby/skills/.agents/skills/portable-agent-kit
node --test "$SKILL/test/contract.test.mjs"
node "$SKILL/test/load-smoke.mjs"
```

The contract test checks actual tool schemas/action policy and documentation without executing actions. The smoke invokes the actual installed Pi CLI `-e` package path and entry-file plus explicit-skill routes, using only a test extension command, **no model call**, no domain action or real settings writes. It creates/removes isolated disposable loader fixtures; it is not zero-write at the OS level or live authority qualification.

These absolute local links are intentional. A different consumer can use its own explicitly reviewed code link or invoke the canonical CLI directly; copying the whole package **including its verified local dependency closure** also works without the original repository. No link is a publication grant or host-loading mechanism. Do not overwrite a preexisting consumer link without inspection and owner authorization.

## Invoke independently of the source repository

```sh
KIT=/Users/I525584/Hobby/skills/extensions/portable-agent-kit
node "$KIT/cli/agent-kit" --help
node "$KIT/cli/agent-kit" --opencli
node "$KIT/cli/agent-kit" occurrence resolve \
  --input /absolute/canonical/extraction.json \
  --catalog /absolute/canonical/catalog.json \
  --source-root /absolute/canonical/consumer-repo \
  --scenario-id campaign-list:67 --step-index 1
# Existing consumer usage remains supported:
node /Users/I525584/Projects/omnichannel-content/.ai/tools/agent-kit --help
```

Inputs above are examples, not created files or selected authentic fixtures. All required input contracts, bounds and external proof requirements remain in [`cli/README.md`](cli/README.md) and each group's documentation. Occurrence source proof defaults only to the invocation's consumer cwd when `--source-root` is omitted; it never guesses the implementation repository. Other source/repository/input paths remain explicit action arguments.

The executable canonicalizes **its trusted code entry only**, including invocation through a reviewed code symlink and Node's preserve-symlinks flags. This is separate from data-path validation: **every symlink component in user inputs, schemas supplied as data, output paths and roots remains rejected**. On macOS use `/private/tmp/...`, not the `/tmp` symlink, for data. Programmatic callers should import canonical package module paths; arbitrary plugin loading is not a CLI capability.

## Dependencies and offline provenance

`package.json` declares exact `ajv@8.20.0` and `ajv-formats@3.0.1`. The complete deduplicated runtime closure also contains `fast-deep-equal@3.1.3`, `fast-uri@3.1.7`, `json-schema-traverse@1.0.0` and `require-from-string@2.0.2`: **six packages, 552 regular files, 1,347,486 bytes**. Only these already installed local packages were copied; no giant repository dependency tree, nested development dependency closure, symlink, installation, lifecycle script or external retrieval was used.

The unmodified local copies live under ignored `node_modules/`. [`dependency-provenance.json`](dependency-provenance.json) records each exact source location, package version, license, dependency declarations and every copied file's SHA-256/length/mode, including upstream license files (MIT except fast-uri's BSD-3-Clause). Duplicate runtime closure copies from the formats source were independently byte-manifest compared before deduplication. These are local observed hashes, not registry authentication or a package lock generated by an installer.

Runtime resolution checks declared versions and the local closure, with **no consumer-root, ancestor dependency, NODE_PATH or SpecForge fallback**. An absent/escaped declared dependency denies validation without attempting installation. `node_modules/` is ignored: a Git-only checkout is **not self-contained until that exact reviewed closure is supplied**. Do not infer readiness from package metadata or silently install/re-resolve replacements. Preserve license files with any authorized dependency copy.

The existing pinned catalog schema is copied unchanged into `cli/schemas/widget-step-patterns.schema.json`; provenance is in [`cli/schemas/catalog-origin.md`](cli/schemas/catalog-origin.md). The OpenCLI schema and its pinned fingerprint remain unchanged. Runtime never reads the original repository's plan or SpecForge source schema.

## Tests: explicit consumer context

The historical 84-ID coverage matrix remains unchanged: **17 full / 63 partial / 4 gated**, all acceptance and plan statuses null. Historical `.ai/tools/...` evidence locators remain provenance; the coverage builder reads executable counterparts from the package itself.

Two test-only environment inputs are required for complete verification, not production CLI configuration:

```sh
export AGENT_KIT_PLAN=/absolute/canonical/consumer/approved-plan.json
export AGENT_KIT_OPENCLI_SOURCE=/absolute/canonical/consumer/opencli-0.1.schema.json
KIT=/Users/I525584/Hobby/skills/extensions/portable-agent-kit
node --test $(find "$KIT/cli/test" "$KIT/cli/groups" -name '*.test.mjs' -type f | sort)
node "$KIT/cli/test/build-coverage.mjs" --check
```

Both inputs must be explicitly available locally. The plan must match the unchanged approved matrix identity/content. The comparison schema must match pinned SHA-256 `77dd6a1202534f90476aabaeccb9ae39c6085ffeafc43a9c323f0dfd057c2d5f`. Verified byte-identical input copies may live in an independent temporary consumer; no plan is embedded in the package and no plan path is guessed from cwd or package root. `buildCoverage({planPath})` also supports an explicit programmatic path. `--check` is read-only; no-argument builder invocation is explicit regeneration of the package's derived matrix only, never the plan.

The baseline contains **348 tests**; four additional portability tests cover code symlinks/preserve flags, independent consumer proof with unchanged data symlink denial, missing local dependencies, and explicit plan input. All mutations remain disposable synthetic fixtures. Two baseline tests perform the already-authorized bounded native-capture and saved-Pi inspections, output no raw payloads, and require their original local sources; availability elsewhere is not guaranteed. They can be explicitly excluded using the documented skip pattern in `cli/README.md`; exclusion is not full-suite evidence.

## Safety and future integration

All **23 action help/OpenCLI contracts**, exit meanings, bounded redaction, mutation flags and external approval/coordination gates remain unchanged. Default mutations and self-declared approval locators remain denied. No real Git/document/evidence/cache publication is granted. Authentic source/cohort selection, authority, document/durability policy, build and ancestry proof, sensitive handling, semantic resolution and live harness enforcement remain separate gates. Tests and relocation are not 84-case acceptance or host integration approval. Restriction boundaries still stop on the first proxy restriction without retries.

The separately authorized canonical usage skill lives at `/Users/I525584/Hobby/skills/.agents/skills/portable-agent-kit/`, never a new root `skills/portable-agent-kit/`. It follows scoped wrapper approval and independent 16-test/actual-loader validation, **not full domain/live acceptance**. The wrapper's original `pi/README.md` and disabled examples remain preserved historical wrapper-phase material; their later-skill statements describe that phase, now superseded only for usage guidance by this README and the canonical skill. The current wrapper preserves closed actions and tested subprocess confinement; the new library-only host bindings do not change that wrapper boundary. Live profile/tool-policy deployment and authentic host approval behavior still require their own reviewed scope and human decisions.
