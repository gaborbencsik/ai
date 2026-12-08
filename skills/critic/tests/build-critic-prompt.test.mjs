import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const skillRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const script = join(skillRoot, "scripts", "build-critic-prompt.mjs");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "critic-skill-"));
  const viktor = join(root, "viktor.md");
  writeFileSync(viktor, `---\nname: viktor\nmodel: old-model\n---\n\nYou are Viktor.\n\nBe read-only.\n`);
  return { root, viktor };
}

function run(args, input) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input });
}

describe("critic request builder", () => {
  it("builds the fixed fresh Pi worker contract", () => {
    const { root, viktor } = fixture();
    try {
      const result = run(["--task", "Review the current diff", "--cwd", root, "--viktor-file", viktor]);
      assert.equal(result.status, 0, result.stderr);
      const request = JSON.parse(result.stdout);
      assert.equal(request.agent, "pi");
      assert.deepEqual(request.agentArgs, [
        "--model", "openai/gpt-5.6-sol", "--thinking", "xhigh",
        "--no-extensions", "--no-skills", "--tools", "read,bash",
      ]);
      assert.equal(request.cwd, root);
      assert.equal(request.closeOnSuccess, true);
      assert.equal(request.onBlocked, "return");
      assert.match(request.prompt, /You are Viktor/);
      assert.match(request.prompt, /Review the current diff/);
      assert.doesNotMatch(request.prompt, /model: old-model/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts task stdin", () => {
    const { root, viktor } = fixture();
    try {
      const result = run(["--stdin", "--cwd", root, "--viktor-file", viktor], "Review this plan\n");
      assert.equal(result.status, 0, result.stderr);
      assert.match(JSON.parse(result.stdout).prompt, /<review-task>\nReview this plan/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects missing and ambiguous input", () => {
    const missing = run([]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /exactly one/);
    const ambiguous = run(["--task", "one", "--stdin"], "two");
    assert.equal(ambiguous.status, 2);
  });

  it("fails when the Viktor definition is missing", () => {
    const result = run(["--task", "review", "--viktor-file", "/missing/viktor.md"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOENT/);
  });

  it("shows help without reading the Viktor file", () => {
    const result = run(["--help"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /gpt-5\.6-sol|Herdr Pi worker/);
  });
});
