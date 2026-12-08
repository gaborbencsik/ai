---
name: build-build-cli
description: Build agent-friendly CLI tools following best practices for non-interactive use, progressive help discovery, idempotent commands, structured output, and composable pipelines. Use when creating new CLIs, adding subcommands, or refactoring existing CLIs to be agent-compatible.
---

# Build Agent-Friendly CLIs

Build CLI tools that work well for both humans AND agents. Based on principles from [Eric Zakariasson's "Building CLIs for agents"](https://x.com/ericzakariasson/status/2036762680401223946).

When the user asks to build a CLI, scaffold subcommands, or make an existing CLI agent-friendly, follow these principles strictly.

## Core Principles

### 1. Non-interactive by default

Every input MUST be passable as a flag. Interactive prompts are a fallback when flags are missing, never the primary path. An agent cannot press arrow keys or type "y" at the right moment.

```bash
# BAD - blocks an agent
$ mycli deploy
? Which environment? (use arrow keys)

# GOOD - works for agents and humans
$ mycli deploy --env staging
```

**Implementation rule:** If a value is required, accept it as `--flag <value>`. If the flag is missing in a TTY, you MAY prompt interactively. If stdin is not a TTY (piped/agent), error immediately with usage.

### 2. Progressive help discovery

Don't dump all docs upfront. An agent runs `mycli`, sees subcommands, picks one, runs `mycli deploy --help`, gets what it needs. No wasted context on commands it won't use.

```
$ mycli
Usage: mycli <command>

Commands:
  deploy    Deploy an application
  build     Build an image
  config    Manage configuration
  service   Manage services

Run 'mycli <command> --help' for details.
```

### 3. --help with examples

Every subcommand gets `--help`, and every `--help` includes examples. Examples do most of the work. An agent pattern-matches off a concrete invocation faster than it reads a description.

```
$ mycli deploy --help
Usage: mycli deploy [options]

Deploy an application to the target environment.

Options:
  --env <name>    Target environment (staging, production)
  --tag <tag>     Image tag (default: latest)
  --force         Skip confirmation
  --dry-run       Preview changes without applying
  --yes           Skip interactive confirmation

Examples:
  mycli deploy --env staging
  mycli deploy --env production --tag v1.2.3
  mycli deploy --env staging --force
```

### 4. Flags and stdin for everything

Agents think in pipelines. They chain commands and pipe output. Don't require positional args in weird orders or fall back to interactive prompts for missing values.

```bash
cat config.json | mycli config import --stdin
mycli deploy --env staging --tag $(mycli build --output tag-only)
```

**Implementation rule:** Accept `--stdin` for any command that takes structured input. Support `--output <format>` (json, text, tag-only, etc.) for composable output.

### 5. Fail fast with actionable errors

If a required flag is missing, don't hang. Error immediately and show the correct invocation. Agents self-correct when you give them something to work with.

```
Error: No image tag specified.
  mycli deploy --env staging --tag <image-tag>
  Available tags: mycli build list --output tags
```

**Implementation rule:** Every error message MUST include: what went wrong, the correct invocation, and optionally a discovery command to find valid values.

### 6. Idempotent commands

Agents retry constantly -- network timeouts, context loss mid-task. Running the same command twice should return "already done, no-op", not create a duplicate.

**Implementation rule:** Commands that create or modify state must check current state first. Return success with a "no-op" indicator if already in the desired state.

### 7. --dry-run for destructive actions

Agents should preview what a deploy or deletion would do before committing. Let them validate the plan, then run it for real.

```bash
$ mycli deploy --env production --tag v1.2.3 --dry-run
Would deploy v1.2.3 to production
  - Stop 3 running instances
  - Pull image registry.io/app:v1.2.3
  - Start 3 new instances
No changes made.

$ mycli deploy --env production --tag v1.2.3
Deployed v1.2.3 to production
```

### 8. --yes / --force to skip confirmations

Humans get "are you sure?" and agents pass `--yes` to bypass it. Safe path is the default, but allow bypassing.

### 9. Predictable command structure

If an agent learns `mycli service list`, it should be able to guess `mycli deploy list` and `mycli config list`. Pick a pattern and use it everywhere.

**Implementation rule:** Use `<resource> <verb>` pattern consistently:
```
mycli service list
mycli service create --name foo
mycli service delete --name foo
mycli deploy list
mycli deploy create --env staging --tag v1.2.3
```

### 10. Return structured data on success

Show the result data. Return identifiers, URLs, durations. Keep it parseable.

```
deployed v1.2.3 to staging
url: https://staging.myapp.com
deploy_id: dep_abc123
duration: 34s
```

**Implementation rule:** Support `--output json` for machine-readable output:
```json
{"status":"deployed","version":"v1.2.3","env":"staging","url":"https://staging.myapp.com","deploy_id":"dep_abc123","duration_s":34}
```

## Implementation Checklist

When building or reviewing a CLI, verify each point:

- [ ] Every required input has a corresponding `--flag`
- [ ] No interactive prompts in the primary (non-TTY) path
- [ ] Root command shows subcommand list, not full docs
- [ ] Every subcommand has `--help` with concrete examples
- [ ] Supports `--stdin` for structured input where applicable
- [ ] Supports `--output json` for machine-readable output
- [ ] Errors show correct invocation + how to discover valid values
- [ ] State-changing commands are idempotent
- [ ] Destructive commands support `--dry-run`
- [ ] Confirmations skippable with `--yes` or `--force`
- [ ] Command structure follows consistent `<resource> <verb>` pattern
- [ ] Success output includes identifiers and actionable data
- [ ] Exit codes are meaningful (0 = success, 1 = error, 2 = usage error)

## Language-Specific Patterns

### Bash (with getopts / manual parsing)

```bash
#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: mycli deploy [options]

Options:
  --env <name>    Target environment (staging, production)
  --tag <tag>     Image tag (default: latest)
  --dry-run       Preview changes without applying
  --yes           Skip confirmation
  --output <fmt>  Output format: text, json (default: text)
  -h, --help      Show this help

Examples:
  mycli deploy --env staging
  mycli deploy --env production --tag v1.2.3 --dry-run
  mycli deploy --env staging --yes --output json
EOF
}

ENV="" TAG="latest" DRY_RUN=false YES=false OUTPUT="text"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)    ENV="$2"; shift 2 ;;
    --tag)    TAG="$2"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    --yes)    YES=true; shift ;;
    --output) OUTPUT="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Error: Unknown option '$1'" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$ENV" ]]; then
  echo "Error: --env is required." >&2
  echo "  mycli deploy --env <staging|production>" >&2
  exit 2
fi
```

### Python (with argparse)

```python
import argparse, sys, json

def build_parser():
    p = argparse.ArgumentParser(
        prog="mycli deploy",
        description="Deploy an application",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""Examples:
  mycli deploy --env staging
  mycli deploy --env production --tag v1.2.3 --dry-run
  mycli deploy --env staging --yes --output json""",
    )
    p.add_argument("--env", required=True, choices=["staging", "production"])
    p.add_argument("--tag", default="latest")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--yes", action="store_true")
    p.add_argument("--output", choices=["text", "json"], default="text")
    return p
```

### Node.js (with commander)

```javascript
import { Command } from "commander";

const deploy = new Command("deploy")
  .description("Deploy an application")
  .requiredOption("--env <name>", "Target environment (staging, production)")
  .option("--tag <tag>", "Image tag", "latest")
  .option("--dry-run", "Preview changes without applying")
  .option("--yes", "Skip confirmation")
  .option("--output <format>", "Output format: text, json", "text")
  .addHelpText("after", `
Examples:
  mycli deploy --env staging
  mycli deploy --env production --tag v1.2.3 --dry-run
  mycli deploy --env staging --yes --output json`)
  .action(async (opts) => { /* ... */ });
```

## Attribution

Principles derived from Eric Zakariasson's ["Building CLIs for agents"](https://x.com/ericzakariasson/status/2036762680401223946) (March 2026).
