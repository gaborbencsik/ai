from __future__ import annotations

import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SKILL = Path(__file__).resolve().parent.parent
BUILD = SKILL / "scripts/build-plan.py"
VALIDATE = SKILL / "scripts/validate_plan.py"
RUN_VALIDATIONS = SKILL / "scripts/run_validations.py"


class StructuredPlanArtifactsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="structured-plan-")
        self.directory = Path(self.temporary.name)
        schemas = self.directory / "schemas"
        schemas.mkdir()
        self.write_json(
            schemas / "initial-state.schema.json",
            {
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "type": "object",
                "additionalProperties": False,
                "required": ["fixture"],
                "properties": {"fixture": {"type": "string", "minLength": 1}},
            },
        )
        self.write_json(
            schemas / "execution.schema.json",
            {
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "type": "object",
                "additionalProperties": False,
                "required": ["executable", "arguments"],
                "properties": {
                    "executable": {"type": "string", "minLength": 1},
                    "arguments": {"type": "array", "items": {"type": "string"}},
                },
            },
        )
        self.write_json(
            schemas / "expected-output.schema.json",
            {
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "type": "object",
                "additionalProperties": False,
                "required": ["exit-code"],
                "properties": {"exit-code": {"type": "integer"}},
            },
        )
        criterion = "The command exits with code zero."
        self.test_case = {
            "id": "TC-001",
            "name": "Accept the smallest valid input",
            "sequence": 10,
            "status": None,
            "requirement-refs": ["valid-input-is-accepted"],
            "acceptance-criteria-refs": [criterion],
            "initial-state": {
                "schema-ref": "schemas/initial-state.schema.json",
                "fixture": "fixtures/minimal.json",
            },
            "execution": {
                "schema-ref": "schemas/execution.schema.json",
                "executable": "node",
                "arguments": ["dist/cli.js", "fixtures/minimal.json"],
            },
            "expected-output": {
                "schema-ref": "schemas/expected-output.schema.json",
                "exit-code": 0,
            },
        }
        self.plan = {
            "$schema": "schema/example.schema.json",
            "name": "Example plan",
            "objective": "Validate the smallest supported input.",
            "requirements": ["valid-input-is-accepted"],
            "acceptance-criteria": [criterion],
            "scope": [
                {
                    "description": "Input validation",
                    "reason": "Required behavior",
                    "status": None,
                }
            ],
            "open-questions": [],
            "test-cases": [self.test_case],
            "validation": [
                {
                    "description": "Run tests",
                    "executable": "npm",
                    "arguments": ["test"],
                }
            ],
        }
        self.plan_path = self.directory / "example.json"
        self.write_plan()

    def tearDown(self) -> None:
        self.temporary.cleanup()

    @staticmethod
    def write_json(path: Path, value: object) -> None:
        path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")

    def write_plan(self) -> None:
        self.write_json(self.plan_path, self.plan)

    def run_script(self, script: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(script), *arguments],
            capture_output=True,
            check=False,
            text=True,
        )

    def test_builds_and_checks_complete_deterministic_artifacts(self) -> None:
        built = self.run_script(BUILD, str(self.plan_path))
        self.assertEqual(built.returncode, 0, built.stderr)
        for relative in (
            "schema/example.schema.json",
            "schema/test-case.schema.json",
            "example.html.j2",
            "example.html",
        ):
            self.assertTrue((self.directory / relative).is_file())
        html = (self.directory / "example.html").read_text(encoding="utf-8")
        self.assertIn("Accept the smallest valid input", html)
        self.assertNotIn("<script", html)
        checked = self.run_script(BUILD, str(self.plan_path), "--check")
        self.assertEqual(checked.returncode, 0, checked.stderr)

        (self.directory / "example.html").write_text("stale\n", encoding="utf-8")
        stale = self.run_script(BUILD, str(self.plan_path), "--check")
        self.assertNotEqual(stale.returncode, 0)
        self.assertIn("Generated HTML is stale", stale.stderr)

    def test_rejects_duplicate_sequence_and_dangling_reference(self) -> None:
        second = copy.deepcopy(self.test_case)
        second["id"] = "TC-002"
        second["requirement-refs"] = ["missing-requirement"]
        self.plan["test-cases"].append(second)
        self.write_plan()
        built = self.run_script(BUILD, str(self.plan_path))
        self.assertNotEqual(built.returncode, 0)
        self.assertIn("duplicate sequence 10", built.stderr)
        self.assertIn("unknown requirement", built.stderr)

    def test_validates_project_payloads_through_schema_ref(self) -> None:
        self.plan["test-cases"][0]["expected-output"]["exit-code"] = "zero"
        self.write_plan()
        self.run_script(BUILD, str(self.plan_path))
        validated = self.run_script(VALIDATE, str(self.plan_path))
        self.assertNotEqual(validated.returncode, 0)
        self.assertIn("expected-output/exit-code", validated.stderr)
        self.assertIn("not of type 'integer'", validated.stderr)

    def test_runs_validation_commands_without_a_shell(self) -> None:
        self.plan["validation"] = [
            {
                "description": "Deterministic check",
                "executable": sys.executable,
                "arguments": ["-c", "print('validated')"],
            }
        ]
        self.write_plan()
        self.assertEqual(self.run_script(BUILD, str(self.plan_path)).returncode, 0)
        passed = self.run_script(RUN_VALIDATIONS, str(self.plan_path))
        self.assertEqual(passed.returncode, 0, passed.stderr)
        self.assertIn("validated", passed.stdout)

        self.plan["validation"][0]["arguments"] = ["-c", "raise SystemExit(3)"]
        self.write_plan()
        failed = self.run_script(RUN_VALIDATIONS, str(self.plan_path))
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("exited with status 3", failed.stdout)


if __name__ == "__main__":
    unittest.main()
