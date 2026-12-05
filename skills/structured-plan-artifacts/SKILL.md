---
name: structured-plan-artifacts
description: Create or revise implementation-free structured plans as canonical JSON with JSON Schema validation, TDD-ordered test cases, a data-driven Jinja2 template, and deterministic standalone HTML. Use for implementation plans, plan schemas, or plan artifact bundles.
compatibility: Requires Python 3 with Jinja2 and jsonschema.
---

# Structured plan artifacts

Produce one canonical plan JSON and derive every companion artifact with the bundled scripts.

## Output location

By default, put every plan-related file exclusively under `<workspace>/temp-plans/<plan-slug>/`. This includes the canonical JSON, copied schemas, project-specific schemas, Jinja2 template, generated HTML, and any other plan companion. Do not create, copy, or leave plan files elsewhere. Use another location only when the user explicitly requests it.

## Author the plan

Use `assets/plan.schema.json` and `assets/test-case.schema.json`. The plan must:

- use kebab-case property names;
- contain requirements as unique human-readable kebab-case strings;
- contain textual acceptance criteria, included scope, open questions, test cases, and safe validation commands;
- omit tasks, phases, decisions, assumptions, risks, and constraints;
- set agent-proposed scope and test-case statuses to `null`; only a human sets `approved` or `rejected`;
- order test cases by unique positive `sequence`, from the smallest TDD step through normal, complex, boundary, and failure cases;
- trace each test case to exact requirement and acceptance-criterion values;
- represent commands as `executable` plus an `arguments` array, never as a shell command string.

Each test case needs `initial-state`, `execution`, and `expected-output`; `cleanup` is optional. These open objects require a `schema-ref` relative to the plan. Write each referenced project schema to validate the object after removing `schema-ref`.

## Build and check

Set the plan's `$schema` to a relative path inside its directory, then run:

```bash
python3 ~/.pi/agent/skills/structured-plan-artifacts/scripts/build-plan.py <plan.json>
python3 ~/.pi/agent/skills/structured-plan-artifacts/scripts/build-plan.py <plan.json> --check
```

The build script copies the standard plan and test-case schemas, copies the Jinja2 template, validates structural and semantic rules, validates project-specific payloads, renders twice, and writes deterministic HTML. `--check` fails on missing, modified, stale, or invalid companions.

When the planned project checks should run, execute them without a shell:

```bash
python3 ~/.pi/agent/skills/structured-plan-artifacts/scripts/run_validations.py <plan.json>
```

Do not hand-edit generated schemas, the copied template, or HTML. Change the canonical JSON, project-specific schemas, or skill assets, then rebuild.
