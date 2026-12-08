#!/usr/bin/env python3

import argparse
import json
import re
from pathlib import Path

import yaml

NAME = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_NAME_LENGTH = 64
MAX_DESCRIPTION_LENGTH = 1024


def utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def frontmatter(text: str) -> tuple[dict[str, object], list[str]]:
    lines = text.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n").splitlines()
    if not lines or lines[0] != "---":
        return {}, ["SKILL.md requires YAML frontmatter"]
    try:
        end = lines.index("---", 1)
    except ValueError:
        return {}, ["SKILL.md requires YAML frontmatter"]

    try:
        parsed = yaml.safe_load("\n".join(lines[1:end]))
    except yaml.YAMLError as error:
        return {}, [f"invalid YAML frontmatter: {error.problem or str(error)}"]
    if not isinstance(parsed, dict):
        return {}, ["YAML frontmatter must be a mapping"]
    return parsed, []


def validate(root: Path) -> list[str]:
    if not root.is_dir():
        return [f"skill directory does not exist: {root}"]

    manifest = root / "SKILL.md"
    if manifest.is_symlink():
        return ["SKILL.md must not be a symlink"]
    if not manifest.is_file():
        return ["SKILL.md is required"]

    text = manifest.read_text(encoding="utf-8")
    fields, errors = frontmatter(text)
    raw_name = fields.get("name")
    name = raw_name if isinstance(raw_name, str) else ""
    if not isinstance(raw_name, str):
        errors.append("frontmatter name must be a string")
    elif not NAME.fullmatch(name):
        errors.append("frontmatter name must be lowercase and hyphenated")
    if len(name) > MAX_NAME_LENGTH:
        errors.append(f"frontmatter name exceeds {MAX_NAME_LENGTH} characters")
    if name != root.name:
        errors.append(f"frontmatter name '{name}' must match directory '{root.name}'")

    raw_description = fields.get("description")
    description = raw_description if isinstance(raw_description, str) else ""
    if not isinstance(raw_description, str) or not description.strip():
        errors.append("frontmatter description is required")
    elif utf16_length(description) > MAX_DESCRIPTION_LENGTH:
        errors.append(f"frontmatter description exceeds {MAX_DESCRIPTION_LENGTH} UTF-16 code units")

    skill_lines = len(text.splitlines())
    if skill_lines > 80:
        errors.append(f"SKILL.md has {skill_lines} lines; maximum is 80")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Validate a compact Pi skill.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""Examples:
  validate.py .agents/skills/release-notes
  validate.py .agents/skills/release-notes --output json""",
    )
    parser.add_argument("skill", type=Path, help="Skill directory containing SKILL.md")
    parser.add_argument("--output", choices=["text", "json"], default="text", help="Output format")
    args = parser.parse_args()

    root = args.skill.expanduser().resolve()
    errors = validate(root)
    result = {"status": "valid" if not errors else "invalid", "path": str(root), "errors": errors}
    if args.output == "json":
        print(json.dumps(result, indent=2))
    elif errors:
        print("\n".join(f"error: {error}" for error in errors))
    else:
        print(f"valid: {root}")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
