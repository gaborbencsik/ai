#!/usr/bin/env python3
"""Render a structured plan deterministically from canonical JSON and Jinja2."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import tempfile

from jinja2 import Environment, FileSystemLoader, StrictUndefined, select_autoescape


def artifact_paths(plan_path: Path) -> tuple[Path, Path]:
    stem = plan_path.with_suffix("")
    return Path(f"{stem}.html.j2"), Path(f"{stem}.html")


def render(plan_path: Path, template_path: Path) -> str:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    environment = Environment(
        loader=FileSystemLoader(str(template_path.parent)),
        autoescape=select_autoescape(["html", "xml"]),
        undefined=StrictUndefined,
        trim_blocks=True,
        lstrip_blocks=True,
        keep_trailing_newline=True,
    )
    environment.policies["json.dumps_kwargs"] = {
        "ensure_ascii": False,
        "sort_keys": True,
    }
    template = environment.get_template(template_path.name)
    return template.render(plan=plan).rstrip("\n") + "\n"


def atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", dir=path.parent, delete=False
    ) as temporary:
        temporary.write(content)
        temporary_path = Path(temporary.name)
    temporary_path.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan", type=Path)
    parser.add_argument("template", nargs="?", type=Path)
    parser.add_argument("output", nargs="?", type=Path)
    arguments = parser.parse_args()

    plan_path = arguments.plan.resolve()
    default_template, default_output = artifact_paths(plan_path)
    template_path = (arguments.template or default_template).resolve()
    output_path = (arguments.output or default_output).resolve()
    content = render(plan_path, template_path)
    atomic_write(output_path, content)
    print(output_path)


if __name__ == "__main__":
    main()
