#!/usr/bin/env python3

import argparse
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

NAME = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MAX_NAME_LENGTH = 64
MAX_DESCRIPTION_LENGTH = 1024


def utf16_length(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Scaffold a compact Pi skill.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""Examples:
  scaffold.py --root .agents/skills --name release-notes --description "Create release notes."
  scaffold.py --root .agents/skills --name release-notes --description "Create release notes." --output json""",
    )
    parser.add_argument("--root", required=True, type=Path, help="Owning repository's skills directory")
    parser.add_argument("--name", required=True, help="Lowercase hyphenated skill name")
    parser.add_argument("--description", required=True, help="Capability and trigger description")
    parser.add_argument("--output", choices=["text", "json"], default="text", help="Output format")
    args = parser.parse_args()

    if not NAME.fullmatch(args.name):
        parser.error("--name must use lowercase letters, numbers, and single hyphens")
    if len(args.name) > MAX_NAME_LENGTH:
        parser.error(f"--name must not exceed {MAX_NAME_LENGTH} characters")
    description = args.description.strip()
    if not description:
        parser.error("--description must not be empty")
    if "\n" in description or "\r" in description:
        parser.error("--description must be one line")
    if utf16_length(description) > MAX_DESCRIPTION_LENGTH:
        parser.error(f"--description must not exceed {MAX_DESCRIPTION_LENGTH} UTF-16 code units")

    target = args.root.expanduser().resolve() / args.name
    content = f"""---
name: {json.dumps(args.name)}
description: {json.dumps(description, ensure_ascii=False)}
---

# {args.name.replace('-', ' ').title()}

## Workflow

1. Define the minimum reliable procedure.
2. Move repeated deterministic work into `scripts/`.
3. Validate outputs before reporting completion.
"""
    manifest = target / "SKILL.md"
    if target.is_symlink():
        parser.error(f"target must not be a symlink: {target}")
    if manifest.is_symlink():
        parser.error(f"SKILL.md must not be a symlink: {manifest}")
    if target.exists():
        if not target.is_dir():
            parser.error(f"target already exists with different contents: {target}")
        conflicting_entries = [
            entry for entry in target.iterdir()
            if entry.name != "SKILL.md" and not entry.name.startswith(".SKILL.md.")
        ]
        if conflicting_entries:
            parser.error(f"target already exists with different contents: {target}")
        if manifest.is_file():
            if manifest.read_text(encoding="utf-8") != content:
                parser.error(f"target already exists with different contents: {target}")
            if manifest.stat().st_mode & 0o777 != 0o644:
                parser.error(f"SKILL.md permissions must be 0644: {manifest}")
            result = {"status": "unchanged", "path": str(target), "markdown_lines": len(content.splitlines())}
            print(json.dumps(result) if args.output == "json" else f"unchanged: {target}")
            return 0

    target.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with NamedTemporaryFile("w", encoding="utf-8", dir=target, prefix=".SKILL.md.", delete=False) as temporary:
            temporary_path = temporary.name
            temporary.write(content)
            temporary.flush()
            os.fsync(temporary.fileno())
        os.chmod(temporary_path, 0o644)
        try:
            os.link(temporary_path, manifest)
            status = "created"
        except FileExistsError:
            if manifest.is_file() and manifest.read_text(encoding="utf-8") == content:
                status = "unchanged"
            else:
                parser.error(f"target changed while scaffolding: {target}")
    finally:
        if temporary_path and os.path.exists(temporary_path):
            os.unlink(temporary_path)

    result = {"status": status, "path": str(target), "markdown_lines": len(content.splitlines())}
    print(json.dumps(result) if args.output == "json" else f"{status}: {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
