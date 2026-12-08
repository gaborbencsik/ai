import { chmodSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { OutputPlan, Result } from "./types.ts";

export function writePlan(plan: OutputPlan, output: string, force: boolean): Result<string> {
  const destination = resolve(output);

  if (existsSync(destination) && !force) return fail(`Output exists: ${destination}. Pass --force to replace it.`);

  if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) return fail(`Refusing symbolic-link output: ${destination}.`);
  const temporary = temporaryPath(destination);

  try {
    mkdirSync(temporary, { recursive: false });

    for (const file of plan.files) writePlannedFile(temporary, file.path, file.content, file.executable);
    replace(destination, temporary, force);

    return { ok: true, value: destination };
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true });
    const detail = error instanceof Error ? error.message : String(error);

    return fail(`Could not write output safely at ${destination}: ${detail}`);
  }
}

function writePlannedFile(root: string, path: string, content: string, executable: boolean): void {
  const destination = resolve(root, path);

  if (!destination.startsWith(`${root}/`)) throw new Error("Unsafe generated path.");
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, content, "utf8");

  if (executable) chmodSync(destination, 0o755);
}

function replace(destination: string, temporary: string, force: boolean): void {
  if (!existsSync(destination)) return renameSync(temporary, destination);

  if (!force) throw new Error("Output exists.");
  const backup = backupPath(destination);
  renameSync(destination, backup);

  try {
    renameSync(temporary, destination);
  } catch {
    restoreOriginal(destination, backup);
  }

  try {
    rmSync(backup, { recursive: true, force: true });
  } catch {
    throw new Error(`Generated output is at ${destination}; original output is retained at ${backup}.`);
  }
}

function restoreOriginal(destination: string, backup: string): never {
  try {
    renameSync(backup, destination);
  } catch {
    throw new Error(`Atomic replacement failed; original output is retained at ${backup}.`);
  }

  throw new Error("Atomic replacement failed; original output was restored.");
}

function temporaryPath(destination: string): string {
  return join(dirname(destination), `.${basename(destination)}.tmp-${process.pid}-${Date.now()}`);
}

function backupPath(destination: string): string {
  return `${destination}.backup-${process.pid}-${Date.now()}`;
}

function fail(message: string): Result<never> {
  return { ok: false, error: { kind: "output", message } };
}
