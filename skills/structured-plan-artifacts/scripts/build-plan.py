#!/usr/bin/env python3
"""Materialize or check the deterministic artifact set for one plan JSON file."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlparse


SKILL_DIRECTORY = Path(__file__).resolve().parent.parent
ASSETS_DIRECTORY = SKILL_DIRECTORY / "assets"
SCRIPTS_DIRECTORY = SKILL_DIRECTORY / "scripts"


def local_schema_path(plan_path: Path, reference: object) -> Path:
    if not isinstance(reference, str) or not reference or "#" in reference:
        raise ValueError("$schema must be a non-empty relative file path")
    parsed = urlparse(reference)
    candidate = Path(reference)
    if parsed.scheme or candidate.is_absolute():
        raise ValueError("$schema must be a relative local file path")
    resolved = (plan_path.parent / candidate).resolve()
    try:
        resolved.relative_to(plan_path.parent.resolve())
    except ValueError as error:
        raise ValueError("$schema must stay inside the plan directory") from error
    return resolved


def artifact_paths(plan_path: Path, plan: dict[str, object]) -> dict[str, Path]:
    stem = plan_path.with_suffix("")
    schema_path = local_schema_path(plan_path, plan.get("$schema"))
    return {
        "schema": schema_path,
        "test-schema": schema_path.parent / "test-case.schema.json",
        "template": Path(f"{stem}.html.j2"),
        "html": Path(f"{stem}.html"),
    }


def expected_assets(paths: dict[str, Path]) -> dict[Path, Path]:
    return {
        paths["schema"]: ASSETS_DIRECTORY / "plan.schema.json",
        paths["test-schema"]: ASSETS_DIRECTORY / "test-case.schema.json",
        paths["template"]: ASSETS_DIRECTORY / "plan.html.j2",
    }


def copy_assets(paths: dict[str, Path]) -> None:
    for destination, source in expected_assets(paths).items():
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)


def check_assets(paths: dict[str, Path]) -> None:
    for destination, source in expected_assets(paths).items():
        if not destination.is_file():
            raise ValueError(f"Missing plan artifact: {destination}")
        if destination.read_bytes() != source.read_bytes():
            raise ValueError(f"Plan artifact differs from skill asset: {destination}")


def run_validation(plan_path: Path) -> None:
    subprocess.run(
        [sys.executable, str(SCRIPTS_DIRECTORY / "validate_plan.py"), str(plan_path)],
        check=True,
    )


def rendered_twice(plan_path: Path, template_path: Path) -> bytes:
    with tempfile.TemporaryDirectory(prefix="structured-plan-render-") as directory:
        first = Path(directory) / "first.html"
        second = Path(directory) / "second.html"
        command = [
            sys.executable,
            str(SCRIPTS_DIRECTORY / "render-plan.py"),
            str(plan_path),
            str(template_path),
        ]
        subprocess.run([*command, str(first)], check=True, capture_output=True)
        subprocess.run([*command, str(second)], check=True, capture_output=True)
        first_bytes = first.read_bytes()
        if first_bytes != second.read_bytes():
            raise ValueError("Rendering is not deterministic")
        return first_bytes


def atomic_write(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("wb", dir=path.parent, delete=False) as temporary:
        temporary.write(content)
        temporary_path = Path(temporary.name)
    temporary_path.replace(path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan", type=Path)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify the artifact set without modifying it.",
    )
    arguments = parser.parse_args()

    plan_path = arguments.plan.resolve()
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    paths = artifact_paths(plan_path, plan)
    if arguments.check:
        check_assets(paths)
    else:
        copy_assets(paths)

    run_validation(plan_path)
    rendered = rendered_twice(plan_path, paths["template"])
    if arguments.check:
        if not paths["html"].is_file():
            raise ValueError(f"Missing plan artifact: {paths['html']}")
        if paths["html"].read_bytes() != rendered:
            raise ValueError(f"Generated HTML is stale: {paths['html']}")
    else:
        atomic_write(paths["html"], rendered)

    for key in ("schema", "test-schema", "template", "html"):
        print(f"{key}: {paths[key]}")


if __name__ == "__main__":
    main()
