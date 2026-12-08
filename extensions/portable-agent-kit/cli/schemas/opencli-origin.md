# Local schema provenance

Copied byte-for-byte from `tools/specforge/packages/advanced-linter/opencli/opencli-0.1.schema.json`. No external retrieval performed for agent-kit. Attribution and compatibility record from its pinned local README follows.

# Pinned OpenCLI 0.1 schema

The package's OpenCLI description is validated against a vendored copy of the current official OpenCLI 0.1 schema.

- Official repository: https://github.com/spectreconsole/open-cli
- Upstream revision: [`e42891559d59e84b1da8a8901450fa37784597ed`](https://github.com/spectreconsole/open-cli/commit/e42891559d59e84b1da8a8901450fa37784597ed)
- Upstream path: `schema.json`
- Immutable retrieval URL: https://raw.githubusercontent.com/spectreconsole/open-cli/e42891559d59e84b1da8a8901450fa37784597ed/schema.json
- Vendored schema filename: `opencli-0.1.schema.json`
- Schema SHA-256: `77dd6a1202534f90476aabaeccb9ae39c6085ffeafc43a9c323f0dfd057c2d5f`
- Retrieved: `2026-10-21T12:16:34Z` (UTC), from the immutable raw GitHub URL above after resolving the official repository's `main`/`HEAD`
- Selected convention field: `optionSeparator`

The selected schema uses `optionSeparator` (not `optionArgumentSeparator`) in its `Conventions` definition. It is self-contained: all `$ref` values are local fragments, so validation does not retrieve mutable external schemas.

## Validator compatibility note

The exact upstream schema contains the email pattern `.+\\@.+\\..+`. That legacy ECMAScript identity escape is rejected when Ajv adds the Unicode (`u`) flag, even though escaping `@` does not change the pattern's meaning. The package therefore keeps the vendored schema byte-for-byte unchanged and runs strict Ajv 2020 validation with `unicodeRegExp: false`. All other strict checks and standard `uri`/`email` format validation remain enabled through `ajv-formats`. This bounded compatibility setting is covered by the pinned schema hash and must be reassessed when the upstream revision changes.

`advanced-linter.json` keeps normative arrays in the same deterministic order as the public CLI contract: the positional operand, help-order options, and exit codes `0`, `1`, and `2`.
