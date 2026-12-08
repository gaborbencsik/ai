---
name: build-build-cli
description: Generate a policy-compliant TypeScript Commander CLI skeleton from a supported OpenCLI 0.1 JSON manifest.
---

# Build Commander CLI Skeletons

Read [the agent-friendly CLI guide](references/agent-friendly-cli-guide.md) and
[the generator reference](references/opencli-generator.md) before using or extending this skill.

Use the skill-local generator with Node.js 22.18+:

```bash
cd <skill-directory>
npm ci
node scripts/cli.ts validate --spec path/to/spec.json
node scripts/cli.ts generate --spec path/to/spec.json --out path/to/new-cli --dry-run
node scripts/cli.ts generate --spec path/to/spec.json --out path/to/new-cli --output json
```

`generate` never installs dependencies in its output. It writes a complete plan through a temporary
sibling directory and atomic rename. Existing output is rejected unless `--force` is explicit;
`--dry-run` writes nothing.

The accepted manifest is the documented OpenCLI 0.1 subset: root `info` and `command`, root and
one-depth command options, command aliases, command positional arguments, and zero/one-value
options. Use `assets/example.json` only as an OpenCLI reference, not as a preferred product schema.

Run `generate --help` for the complete contract. Validate before generation and stop on validation
errors; unsupported nesting, unsafe identifiers, duplicate flags, ambiguous arity, and unsupported
option arities are intentionally rejected before output is written.

The generated CLI has Commander presentation/register modules, business `Result`/`DomainError`
types, per-command not-implemented stubs, preflight, tests, and a deterministic Commander lockfile.
Replace business stubs without reversing the CLI-to-adapters-to-business dependency direction.
