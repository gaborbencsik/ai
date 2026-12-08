import json
import subprocess
import tempfile
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
SCAFFOLD = SKILL_ROOT / "scripts" / "scaffold.py"
VALIDATE = SKILL_ROOT / "scripts" / "validate.py"


class SkillScriptsTest(unittest.TestCase):
    def run_script(self, script: Path, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["python3", str(script), *args],
            capture_output=True,
            check=False,
            text=True,
        )

    def test_scaffold_creates_valid_compact_skill(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            result = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "sample-skill",
                "--description",
                "Handle: sample # tasks.",
                "--output",
                "json",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result.stdout)
            target = Path(payload["path"])
            self.assertEqual(payload["status"], "created")
            self.assertLessEqual(payload["markdown_lines"], 80)
            self.assertTrue((target / "SKILL.md").is_file())
            self.assertEqual((target / "SKILL.md").stat().st_mode & 0o777, 0o644)
            self.assertIn('description: "Handle: sample # tasks."', (target / "SKILL.md").read_text(encoding="utf-8"))
            validation = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(validation.returncode, 0, validation.stdout + validation.stderr)
            self.assertEqual(json.loads(validation.stdout)["status"], "valid")

    def test_scaffold_rejects_invalid_input_and_conflicting_target(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            invalid = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "Bad_Name",
                "--description",
                "Handle sample tasks.",
            )
            self.assertEqual(invalid.returncode, 2)
            empty = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "sample-skill",
                "--description",
                "   ",
            )
            self.assertEqual(empty.returncode, 2)
            self.assertIn("must not be empty", empty.stderr)
            multiline = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "sample-skill",
                "--description",
                "first line\nsecond line",
            )
            self.assertEqual(multiline.returncode, 2)
            self.assertIn("must be one line", multiline.stderr)
            long_name = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "a" * 65,
                "--description",
                "Handle sample tasks.",
            )
            self.assertEqual(long_name.returncode, 2)
            self.assertIn("64 characters", long_name.stderr)
            long_description = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "sample-skill",
                "--description",
                "😀" * 513,
            )
            self.assertEqual(long_description.returncode, 2)
            self.assertIn("1024 UTF-16 code units", long_description.stderr)

            arguments = (
                "--root",
                directory,
                "--name",
                "sample-skill",
                "--description",
                "Handle sample tasks.",
                "--output",
                "json",
            )
            created = self.run_script(SCAFFOLD, *arguments)
            self.assertEqual(created.returncode, 0, created.stderr)
            unchanged = self.run_script(SCAFFOLD, *arguments)
            self.assertEqual(unchanged.returncode, 0, unchanged.stderr)
            self.assertEqual(json.loads(unchanged.stdout)["status"], "unchanged")
            (Path(directory) / "sample-skill" / "SKILL.md").chmod(0o666)
            unsafe_permissions = self.run_script(SCAFFOLD, *arguments)
            self.assertEqual(unsafe_permissions.returncode, 2)
            self.assertIn("permissions must be 0644", unsafe_permissions.stderr)
            (Path(directory) / "sample-skill" / "SKILL.md").chmod(0o644)

            reserved = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "null",
                "--description",
                "true",
                "--output",
                "json",
            )
            self.assertEqual(reserved.returncode, 0, reserved.stderr)
            reserved_target = Path(json.loads(reserved.stdout)["path"])
            self.assertIn('name: "null"', (reserved_target / "SKILL.md").read_text(encoding="utf-8"))
            self.assertEqual(self.run_script(VALIDATE, str(reserved_target)).returncode, 0)

            target = Path(directory) / "sample-skill"
            (target / "SKILL.md").write_text("conflict\n", encoding="utf-8")
            conflicting = self.run_script(SCAFFOLD, *arguments)
            self.assertEqual(conflicting.returncode, 2)
            self.assertIn("different contents", conflicting.stderr)

    def test_validate_reports_contract_failures(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "wrong-directory"
            target.mkdir()
            lines = [
                "---",
                "name: Bad_Name",
                "description:",
                "---",
                *[f"line {index}" for index in range(77)],
            ]
            (target / "SKILL.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
            result = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(result.returncode, 1)
            errors = "\n".join(json.loads(result.stdout)["errors"])
            self.assertIn("lowercase and hyphenated", errors)
            self.assertIn("must match directory", errors)
            self.assertIn("description is required", errors)
            self.assertIn("maximum is 80", errors)

            valid_lines = [
                "---",
                "name: wrong-directory",
                "description: Valid boundary.",
                "---",
                *[f"line {index}" for index in range(76)],
            ]
            (target / "SKILL.md").write_text("\n".join(valid_lines) + "\n", encoding="utf-8")
            boundary = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(boundary.returncode, 0, boundary.stdout + boundary.stderr)

    def test_validate_accepts_quoted_name_and_folded_description(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "sample-skill"
            target.mkdir()
            (target / "SKILL.md").write_text(
                '---\nname: "sample-skill"\ndescription: >-\n  Handle sample\n  tasks.\nmetadata:\n  owner: platform\n---\n',
                encoding="utf-8",
            )
            result = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "valid")

    def test_scaffold_is_conflict_safe_under_concurrency(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            arguments = [
                "python3",
                str(SCAFFOLD),
                "--root",
                directory,
                "--name",
                "parallel-skill",
                "--description",
                "Handle parallel scaffolding.",
                "--output",
                "json",
            ]
            processes = [subprocess.Popen(arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(4)]
            results = [process.communicate(timeout=10) + (process.returncode,) for process in processes]
            self.assertTrue(all(returncode == 0 for _, _, returncode in results), results)
            statuses = [json.loads(stdout)["status"] for stdout, _, _ in results]
            self.assertEqual(statuses.count("created"), 1)
            self.assertEqual(statuses.count("unchanged"), 3)
            manifest = Path(directory) / "parallel-skill" / "SKILL.md"
            self.assertEqual(manifest.stat().st_mode & 0o777, 0o644)

    def test_validate_rejects_runtime_incompatible_scalars_and_limits(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "null"
            target.mkdir()
            (target / "SKILL.md").write_text("---\nname: null\ndescription: true\n---\n", encoding="utf-8")
            scalars = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(scalars.returncode, 1)
            self.assertIn("name must be a string", scalars.stdout)
            self.assertIn("description is required", scalars.stdout)

            long_name = "a" * 65
            long_description = "😀" * 513
            long_target = Path(directory) / long_name
            long_target.mkdir()
            (long_target / "SKILL.md").write_text(
                f'---\nname: "{long_name}"\ndescription: "{long_description}"\n---\n',
                encoding="utf-8",
            )
            limits = self.run_script(VALIDATE, str(long_target), "--output", "json")
            self.assertEqual(limits.returncode, 1)
            self.assertIn("exceeds 64 characters", limits.stdout)
            self.assertIn("exceeds 1024 UTF-16 code units", limits.stdout)

    def test_rejects_manifest_symlinks(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            outside = root / "outside.md"
            outside.write_text('---\nname: linked-skill\ndescription: "Linked."\n---\n', encoding="utf-8")
            target = root / "linked-skill"
            target.mkdir()
            (target / "SKILL.md").symlink_to(outside)

            validation = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(validation.returncode, 1)
            self.assertIn("must not be a symlink", validation.stdout)

            scaffold = self.run_script(
                SCAFFOLD,
                "--root",
                directory,
                "--name",
                "linked-skill",
                "--description",
                "Linked.",
            )
            self.assertEqual(scaffold.returncode, 2)
            self.assertIn("must not be a symlink", scaffold.stderr)

    def test_validate_rejects_malformed_frontmatter_and_missing_paths(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            missing_directory = self.run_script(VALIDATE, str(root / "missing"), "--output", "json")
            self.assertEqual(missing_directory.returncode, 1)
            self.assertIn("does not exist", missing_directory.stdout)

            missing_manifest = self.run_script(VALIDATE, str(root), "--output", "json")
            self.assertEqual(missing_manifest.returncode, 1)
            self.assertIn("SKILL.md is required", missing_manifest.stdout)

            target = root / "sample-skill"
            target.mkdir()
            (target / "SKILL.md").write_text("---\nname: sample-skill\n", encoding="utf-8")
            malformed = self.run_script(VALIDATE, str(target), "--output", "json")
            self.assertEqual(malformed.returncode, 1)
            self.assertIn("requires YAML frontmatter", malformed.stdout)


if __name__ == "__main__":
    unittest.main()
