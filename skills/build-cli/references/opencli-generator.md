# OpenCLI Generator Reference

## Commands

```bash
node scripts/cli.ts validate --spec spec.json [--output text|json]
node scripts/cli.ts generate --spec spec.json --out new-cli [--name cli-name] [--dry-run] [--force] [--output text|json]
```

Validation and usage failures exit `2`; output failures exit `1`. JSON output is one structured
object on the command's standard stream. `--dry-run` builds every file in memory and does not create
an output directory.

## Supported OpenCLI 0.1 subset

The JSON root must contain `"opencli": "0.1"` and a `command` object. Optional `info.description`
and `info.version` are preserved where useful. The root command supplies the CLI name, description,
and root options. Its positional arguments are rejected.

Commands are supported exactly one level below the root. Each command can have safe kebab-case names,
aliases, descriptions, examples, hidden status, positional arguments, and options. Positional
arguments may be required, optional, or variadic when OpenCLI arity has a positive minimum and no
maximum. Required arguments cannot follow optional or variadic arguments.

Options accept zero or one non-variadic argument. Long and short aliases, descriptions, hidden
status, `acceptedValues`, `recursive`, and primitive `x-default` metadata are translated where
Commander supports them. Recursive root options are copied to child commands. `x-negatable` is
accepted only for a zero-value `--no-*` option; Commander derives its negation behavior directly
from that flag name, so the normalized model does not retain redundant negatable state. Root-only
options remain root-only.

## Intentional rejections

The generator rejects nested commands, root positionals, multi-value options, unsafe names or flags,
unsafe defaults, malformed metadata, duplicate commands, duplicate flags, child/root recursive flag
collisions, reserved Commander flags (including root `--output`), ambiguous arity, and existing
output without `--force`. It validates before it plans or writes files.

## Output shape

Output follows the repository policy: the skill root has only `SKILL.md`, `package.json`, and
`package-lock.json`; every command directory has `command`, `register`, and `types` modules. Source
files keep one public function at the top and use Commander presentation modules that call business
stubs. The output lockfile pins Commander 14.0.0; run `npm ci` only after generation.
