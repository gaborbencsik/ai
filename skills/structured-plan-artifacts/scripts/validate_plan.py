#!/usr/bin/env python3
"""Validate structured plans, references, ordering, and project-specific payloads."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import re
from typing import Any
from urllib.parse import unquote, urlparse

from jsonschema import Draft202012Validator
from referencing import Registry, Resource


PROJECT_FIELDS = ("initial-state", "execution", "expected-output", "cleanup")
SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


@dataclass(frozen=True)
class ValidationResult:
    errors: tuple[str, ...]
    plan: dict[str, Any]
    plan_path: Path
    schema_path: Path

    @property
    def valid(self) -> bool:
        return not self.errors


def read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"Cannot read JSON {path}: {error}") from error


def local_reference_path(base_directory: Path, reference: Any, label: str) -> Path:
    if (
        not isinstance(reference, str)
        or not reference
        or "#" in reference
        or Path(reference).is_absolute()
        or SCHEME.match(reference)
    ):
        raise ValueError(f"{label} must be a relative local path: {reference}")
    return (base_directory / reference).resolve()


def registry() -> Registry:
    def retrieve(uri: str) -> Resource:
        parsed = urlparse(uri)
        if parsed.scheme != "file":
            raise ValueError(f"Only local schema references are supported: {uri}")
        path = Path(unquote(parsed.path))
        schema = read_json(path)
        schema["$id"] = path.as_uri()
        return Resource.from_contents(schema)

    return Registry(retrieve=retrieve)


def schema_errors(instance: Any, schema_path: Path, label: str = "") -> list[str]:
    schema = read_json(schema_path)
    schema["$id"] = schema_path.as_uri()
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema, registry=registry())
    errors = []
    for error in sorted(validator.iter_errors(instance), key=lambda item: list(item.path)):
        location = "/" + "/".join(str(item) for item in error.absolute_path)
        errors.append(f"{label}{location}: {error.message}")
    return errors


def duplicates(values: list[Any]) -> list[Any]:
    seen: set[Any] = set()
    repeated: set[Any] = set()
    for value in values:
        if value in seen:
            repeated.add(value)
        seen.add(value)
    return sorted(repeated, key=str)


def semantic_errors(plan: dict[str, Any]) -> list[str]:
    errors = []
    requirements = set(plan["requirements"])
    criteria = set(plan["acceptance-criteria"])
    test_cases = plan["test-cases"]

    for duplicate in duplicates([test_case["id"] for test_case in test_cases]):
        errors.append(f"/test-cases: duplicate id {duplicate!r}")
    for duplicate in duplicates(
        [test_case["sequence"] for test_case in test_cases]
    ):
        errors.append(f"/test-cases: duplicate sequence {duplicate}")

    previous = 0
    for index, test_case in enumerate(test_cases):
        if test_case["sequence"] <= previous:
            errors.append(
                f"/test-cases/{index}/sequence: values must increase in array order"
            )
        previous = test_case["sequence"]
        for reference in test_case["requirement-refs"]:
            if reference not in requirements:
                errors.append(
                    f"/test-cases/{index}/requirement-refs: "
                    f"unknown requirement {reference!r}"
                )
        for reference in test_case["acceptance-criteria-refs"]:
            if reference not in criteria:
                errors.append(
                    f"/test-cases/{index}/acceptance-criteria-refs: "
                    f"unknown acceptance criterion {reference!r}"
                )
    return errors


def project_object_errors(plan: dict[str, Any], plan_path: Path) -> list[str]:
    errors = []
    for index, test_case in enumerate(plan["test-cases"]):
        for field in PROJECT_FIELDS:
            value = test_case.get(field)
            if value is None:
                continue
            label = f"/test-cases/{index}/{field}"
            try:
                schema_path = local_reference_path(
                    plan_path.parent, value["schema-ref"], f"{label}/schema-ref"
                )
                payload = {key: item for key, item in value.items() if key != "schema-ref"}
                errors.extend(schema_errors(payload, schema_path, label))
            except (KeyError, TypeError, ValueError) as error:
                errors.append(f"{label}: {error}")
    return errors


def validate_plan(input_path: str | Path) -> ValidationResult:
    plan_path = Path(input_path).resolve()
    plan = read_json(plan_path)
    if not isinstance(plan, dict):
        raise ValueError("The plan root must be an object")
    schema_path = local_reference_path(plan_path.parent, plan.get("$schema"), "/$schema")
    errors = schema_errors(plan, schema_path)
    if not errors:
        errors.extend(semantic_errors(plan))
        errors.extend(project_object_errors(plan, plan_path))
    return ValidationResult(tuple(sorted(errors)), plan, plan_path, schema_path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan", type=Path)
    arguments = parser.parse_args()
    result = validate_plan(arguments.plan)
    if not result.valid:
        for error in result.errors:
            print(f"- {error}", file=__import__("sys").stderr)
        raise SystemExit(1)
    print(f"Valid plan: {result.plan_path}")


if __name__ == "__main__":
    main()
