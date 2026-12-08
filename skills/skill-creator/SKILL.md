---
name: skill-creator
description: Create or revise minimal Pi skills with concise instructions and scripts for repeated work. Use for skill design, scaffolding, or simplification.
---

# Skill creator

Create the smallest skill that reliably changes agent behavior.

## Before writing

1. Read the target repository's skill-management instructions; in this catalog, canonical skills live under `.agents/skills/` and global registrations under `~/.agents/skills/` are symlinks.
2. Extract intent from context; ask only for missing facts that change behavior.
3. Define two or three realistic acceptance examples.

## Hard limit

- `SKILL.md`: maximum **80 lines**.
- Frontmatter `name`: lowercase hyphenated string, maximum **64 characters**; `description`: non-empty string, maximum **1,024 characters**.
- Default to no references; add one only when it can be loaded conditionally.
- Keep every reference focused on one narrow question and remove non-operational prose.

## Content test

Keep a line only if it changes an action, defines an input/output contract, or prevents a likely failure. Delete introductions, rationale, repetition, generic advice, duplicate examples, and facts available in referenced skills. Include an example only when the intended behavior is not obvious; use the minimum number needed.

## Use scripts

Move deterministic repeated work—validation, parsing, conversion, scaffolding, and formatting—into scripts. When a script is a CLI, read `../build-cli/SKILL.md` and follow its interface patterns. Do not script judgment requiring language understanding.

## Workflow

1. Run `scripts/scaffold.py` for a new skill.
2. Write the minimum complete procedure.
3. Extract repeated mechanics into scripts.
4. Add focused tests for scripts and safety-critical behavior.
5. Run `scripts/validate.py <skill-directory>`.
6. Test trigger, non-trigger, and failure cases.
7. Follow the target repository's registration rules. In this catalog, inspect the destination before linking the canonical package into `~/.agents/skills/`; never overwrite a directory or conflicting link.

## Commands

```bash
python3 scripts/scaffold.py --root <repo>/.agents/skills --name <name> --description "<one sentence>"
python3 scripts/validate.py <repo>/.agents/skills/<name> --output json
```
