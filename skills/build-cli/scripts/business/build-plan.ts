import { createPlan } from "./create-plan.ts";
import { normalizeSpec } from "./normalize-spec.ts";
import { readSpec } from "./read-spec.ts";
import type { OutputPlan, Result } from "./types.ts";

export function buildPlan(specPath: string, name?: string): Result<OutputPlan> {
  const input = readSpec(specPath);

  if (!input.ok) return input;
  const normalized = normalizeSpec(input.value);

  if (!normalized.ok) return normalized;
  const outputName = name ?? normalized.value.name;

  if (!safePackageName(outputName)) return { ok: false, error: { kind: "validation", message: "--name must be a lowercase package-safe name." } };

  return { ok: true, value: createPlan(normalized.value, outputName) };
}

function safePackageName(value: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(value);
}
