#!/usr/bin/env bash
set -eu

SKILL_DIR=$(CDPATH= cd -P -- "$(dirname -- "$0")/.." && pwd -P)

if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || major === 22 && minor >= 18 ? 0 : 1)'; then
  printf 'Node.js >= 22.18 is required.\n' >&2
  exit 1
fi

if [ ! -f "$SKILL_DIR/node_modules/commander/package.json" ] || [ ! -f "$SKILL_DIR/node_modules/handlebars/package.json" ]; then
  printf 'Skill-local dependencies are missing. Run npm ci in %s.\n' "$SKILL_DIR" >&2
  exit 1
fi

printf 'Preflight passed.\n'
