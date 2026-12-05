#!/usr/bin/env python3
"""Run a plan's structured validation commands sequentially without a shell."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import subprocess

from validate_plan import validate_plan


def run_validations(plan_path: Path) -> int:
    result = validate_plan(plan_path)
    if not result.valid:
        for error in result.errors:
            print(f"- {error}")
        return 1

    for index, command in enumerate(result.plan["validation"], start=1):
        working_directory = (
            result.plan_path.parent / command.get("working-directory", ".")
        ).resolve()
        environment = {**os.environ, **command.get("environment", {})}
        timeout = command.get("timeout-ms")
        print(f"[{index}] {command['description']}")
        try:
            completed = subprocess.run(
                [command["executable"], *command["arguments"]],
                cwd=working_directory,
                env=environment,
                shell=False,
                timeout=timeout / 1000 if timeout is not None else None,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            print(f"- {error}")
            return 1
        if completed.returncode != 0:
            print(f"- Validation {index} exited with status {completed.returncode}")
            return 1
    print("All validation commands passed.")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan", type=Path)
    arguments = parser.parse_args()
    raise SystemExit(run_validations(arguments.plan.resolve()))


if __name__ == "__main__":
    main()
