import { normalizeSpec } from "./normalize-spec.ts";
import { readSpec } from "./read-spec.ts";
import type { Result, SpecModel } from "./types.ts";

export function validatePlan(specPath: string): Result<SpecModel> {
  const input = readSpec(specPath);

  return input.ok ? normalizeSpec(input.value) : input;
}
