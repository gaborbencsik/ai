import { validatePlan } from "../../business/validate-plan.ts";
import type { DomainError, SpecModel } from "../../business/types.ts";
import type { ValidateOptions } from "./validate.types.ts";

export function runValidate(options: ValidateOptions): void {
  const result = validatePlan(options.spec);

  if (!result.ok) return presentError(result.error, options.output);
  presentSpec(result.value, options.output);
}

function presentSpec(spec: SpecModel, output: "text" | "json"): void {
  const response = { valid: true, name: spec.name, commands: spec.commands.map((command) => command.name) };
  console.log(output === "json" ? JSON.stringify(response) : `Valid OpenCLI 0.1 spec for ${response.name} (${response.commands.length} commands)`);
}

function presentError(error: DomainError, output: "text" | "json"): void {
  const response = { valid: false, error: error.message, kind: error.kind };
  console.error(output === "json" ? JSON.stringify(response) : `Error: ${error.message}`);
  process.exitCode = 2;
}
