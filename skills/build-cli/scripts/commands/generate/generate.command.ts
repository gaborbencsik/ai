import { buildPlan } from "../../business/build-plan.ts";
import { writePlan } from "../../business/write-plan.ts";
import type { DomainError, OutputPlan } from "../../business/types.ts";
import type { GenerateOptions } from "./generate.types.ts";

export function runGenerate(options: GenerateOptions): void {
  const planned = buildPlan(options.spec, options.name);

  if (!planned.ok) return presentError(planned.error, options.output);

  if (options.dryRun) return presentPlan(planned.value, options.output, undefined);
  const written = writePlan(planned.value, options.out, options.force);

  if (!written.ok) return presentError(written.error, options.output);
  presentPlan(planned.value, options.output, written.value);
}

function presentPlan(plan: OutputPlan, output: "text" | "json", destination: string | undefined): void {
  const response = { status: destination === undefined ? "dry_run" : "generated", name: plan.name, output: destination, files: plan.files.map((file) => file.path) };
  console.log(output === "json" ? JSON.stringify(response) : text(response));
}

function text(response: { status: string; name: string; output: string | undefined; files: string[] }): string {
  const heading = response.output === undefined ? `Would generate ${response.name}` : `Generated ${response.name} at ${response.output}`;

  return `${heading}\n${response.files.map((file) => `  ${file}`).join("\n")}`;
}

function presentError(error: DomainError, output: "text" | "json"): void {
  const response = { error: error.message, kind: error.kind };
  console.error(output === "json" ? JSON.stringify(response) : `Error: ${error.message}`);
  process.exitCode = error.kind === "validation" || error.kind === "input" ? 2 : 1;
}
