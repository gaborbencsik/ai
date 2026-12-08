import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { writePlan } from "../business/write-plan.ts";
import type { OutputPlan } from "../business/types.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const cli = join(root, "scripts/cli.ts");
const fixture = join(root, "assets/minimal.json");

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

function runGenerated(output: string, ...args: string[]) {
  return spawnSync(process.execPath, [join(output, "scripts/cli.ts"), ...args], { encoding: "utf8" });
}

function installGenerated(output: string): void {
  const result = spawnSync("npm", ["ci"], { cwd: output, encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
}

function temporary(): string {
  return mkdtempSync(join(tmpdir(), "build-cli-test-"));
}

test("root help discovers validation and generation", () => {
  const result = run("--help");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /validate/);
  assert.match(result.stdout, /generate/);
});

test("generator usage errors retain exit code 2", () => {
  const missingValidationSpec = run("validate");
  const missingGenerationSpec = run("generate", "--out", "output");
  const missingGenerationOutput = run("generate", "--spec", fixture);

  assert.equal(missingValidationSpec.status, 2);
  assert.equal(missingGenerationSpec.status, 2);
  assert.equal(missingGenerationOutput.status, 2);
});

test("validates a minimal OpenCLI specification as JSON", () => {
  const result = run("validate", "--spec", fixture, "--output", "json");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { valid: true, name: "fixture-cli", commands: ["greet"] });
});

test("dry-run plans a skeleton without writing", () => {
  const directory = temporary();
  const output = join(directory, "generated");
  const result = run("generate", "--spec", fixture, "--out", output, "--dry-run", "--output", "json");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, "dry_run");
  assert.equal(existsSync(output), false);
  rmSync(directory, { recursive: true, force: true });
});

test("generates the expected Commander skeleton", () => {
  const directory = temporary();
  const output = join(directory, "generated");
  const result = run("generate", "--spec", fixture, "--out", output, "--output", "json");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(output, "scripts/commands/greet/greet.register.ts")), true);
  assert.match(readFileSync(join(output, "scripts/cli.ts"), "utf8"), /addGreetCommand/);
  assert.match(readFileSync(join(output, "scripts/commands/greet/greet.register.ts"), "utf8"), /--verbose/);
  rmSync(directory, { recursive: true, force: true });
});

test("generated CLI presents results and preserves usage exit code 2", () => {
  const directory = temporary();
  const output = join(directory, "generated");
  const generated = run("generate", "--spec", fixture, "--out", output);

  assert.equal(generated.status, 0, generated.stderr);
  installGenerated(output);
  const behavior = runGenerated(output, "greet", "Ada", "--output", "json");
  const missingArgument = runGenerated(output, "greet");
  const invalidChoice = runGenerated(output, "greet", "Ada", "--style", "invalid");

  assert.equal(behavior.status, 0, behavior.stderr);
  assert.equal(JSON.parse(behavior.stdout).status, "not_implemented");
  assert.equal(missingArgument.status, 2);
  assert.equal(invalidChoice.status, 2);
  rmSync(directory, { recursive: true, force: true });
});

test("force replacement removes the original sibling backup", () => {
  const directory = temporary();
  const output = join(directory, "generated");
  const plan: OutputPlan = { name: "fixture", files: [{ path: "marker.txt", content: "new", executable: false }] };

  mkdirSync(output);
  writeFileSync(join(output, "marker.txt"), "old", "utf8");
  const result = writePlan(plan, output, true);

  assert.equal(result.ok, true);
  assert.equal(readFileSync(join(output, "marker.txt"), "utf8"), "new");
  assert.equal(readdirSync(directory).some((entry) => entry.includes(".backup-")), false);
  rmSync(directory, { recursive: true, force: true });
});

test("rejects nested commands before writing", () => {
  const directory = temporary();
  const spec = join(directory, "nested.json");
  writeFileSync(spec, nestedSpec(), "utf8");
  const result = run("generate", "--spec", spec, "--out", join(directory, "output"));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Nested commands/);
  rmSync(directory, { recursive: true, force: true });
});

test("rejects root output options before writing", () => {
  const directory = temporary();
  const spec = join(directory, "root-output.json");

  writeFileSync(spec, JSON.stringify({ opencli: "0.1", command: { name: "example", options: [{ name: "--output" }] } }), "utf8");
  const result = run("validate", "--spec", spec);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /Option --output conflicts/);
  rmSync(directory, { recursive: true, force: true });
});

test("rejects duplicate command options before writing", () => {
  const directory = temporary();
  const spec = join(directory, "duplicate.json");
  writeFileSync(spec, duplicateSpec(), "utf8");
  const result = run("validate", "--spec", spec);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /repeats option/);
  rmSync(directory, { recursive: true, force: true });
});

function nestedSpec(): string {
  return JSON.stringify({ opencli: "0.1", command: { name: "example", commands: [{ name: "one", commands: [{ name: "two" }] }] } });
}

function duplicateSpec(): string {
  return JSON.stringify({ opencli: "0.1", command: { name: "example", commands: [{ name: "one", options: [{ name: "--tag" }, { name: "--tag" }] }] } });
}
