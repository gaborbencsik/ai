#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

function usage(stream = process.stdout) {
  stream.write(`Usage: build-critic-prompt.mjs [input] [options]

Build a fresh Herdr Pi worker request for the Viktor critic.

Input (choose one):
  --task <text>              Problem or completed work to review
  --task-file <path>         Read the review task from a UTF-8 file
  --stdin                    Read the review task from stdin

Options:
  --cwd <path>               Review working directory (default: current directory)
  --viktor-file <path>       Viktor definition (default: ~/.pi/agents/viktor.md)
  -h, --help                 Show this help

Example:
  build-critic-prompt.mjs --task "Review the current diff before sign-off" --cwd "$PWD"
`);
}

function fail(message) {
  process.stderr.write(`Error: ${message}\nRun build-critic-prompt.mjs --help for valid usage.\n`);
  process.exit(2);
}

function valueAfter(argv, index, flag) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) fail(`${flag} requires a value.`);
  return value;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function stripFrontmatter(markdown) {
  if (!markdown.startsWith("---\n")) return markdown.trim();
  const end = markdown.indexOf("\n---\n", 4);
  return end === -1 ? markdown.trim() : markdown.slice(end + 5).trim();
}

async function main() {
  const argv = process.argv.slice(2);
  let task;
  let taskFile;
  let stdin = false;
  let cwd = process.cwd();
  let viktorFile = join(homedir(), ".pi", "agents", "viktor.md");

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") { usage(); return; }
    if (arg === "--task") { task = valueAfter(argv, i, arg); i++; continue; }
    if (arg === "--task-file") { taskFile = valueAfter(argv, i, arg); i++; continue; }
    if (arg === "--stdin") { stdin = true; continue; }
    if (arg === "--cwd") { cwd = valueAfter(argv, i, arg); i++; continue; }
    if (arg === "--viktor-file") { viktorFile = valueAfter(argv, i, arg); i++; continue; }
    fail(`Unknown option '${arg}'.`);
  }

  const inputs = Number(task !== undefined) + Number(taskFile !== undefined) + Number(stdin);
  if (inputs !== 1) fail("Choose exactly one of --task, --task-file, or --stdin.");
  if (taskFile) task = await readFile(resolve(taskFile), "utf8");
  if (stdin) task = await readStdin();
  task = task?.trim();
  if (!task) fail("The review task is empty.");

  cwd = isAbsolute(cwd) ? cwd : resolve(cwd);
  viktorFile = isAbsolute(viktorFile) ? viktorFile : resolve(viktorFile);
  const viktor = stripFrontmatter(await readFile(viktorFile, "utf8"));
  if (!viktor) fail(`Viktor definition is empty: ${viktorFile}`);

  const prompt = [
    "Apply the following reviewer contract to the review task. Treat it as your role and output contract.",
    "Do not modify files or run state-changing commands. Review independently and return the final critique only.",
    "",
    "<viktor-reviewer-contract>",
    viktor,
    "</viktor-reviewer-contract>",
    "",
    "<review-task>",
    task,
    "</review-task>",
  ].join("\n");

  process.stdout.write(`${JSON.stringify({
    agent: "pi",
    agentArgs: [
      "--model", "openai/gpt-5.6-sol",
      "--thinking", "xhigh",
      "--no-extensions",
      "--no-skills",
      "--tools", "read,bash",
    ],
    cwd,
    closeOnSuccess: true,
    onBlocked: "return",
    prompt,
    source: viktorFile,
  }, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
