import { Option } from "commander";
import type { Command } from "commander";

import { runValidate } from "./validate.command.ts";
import type { ValidateOptions } from "./validate.types.ts";

export function addValidateCommand(program: Command): void {
  program.command("validate").description("Validate and normalize an OpenCLI 0.1 specification.")
    .requiredOption("--spec <path>", "OpenCLI JSON specification")
    .addOption(new Option("--output <format>", "text or json").choices(["text", "json"]).default("text"))
    .addHelpText("after", "\nExamples:\n  build-cli validate --spec spec.json\n  build-cli validate --spec spec.json --output json")
    .action((options: ValidateOptions) => runValidate(options));
}
