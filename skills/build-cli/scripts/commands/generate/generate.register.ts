import { Option } from "commander";
import type { Command } from "commander";

import { runGenerate } from "./generate.command.ts";
import type { GenerateOptions } from "./generate.types.ts";

export function addGenerateCommand(program: Command): void {
  program.command("generate").description("Generate a Commander CLI skeleton from an OpenCLI 0.1 specification.")
    .requiredOption("--spec <path>", "OpenCLI JSON specification")
    .requiredOption("--out <path>", "new output directory")
    .option("--name <name>", "package and CLI name override")
    .option("--dry-run", "plan output without writing")
    .option("--force", "replace an existing output directory")
    .addOption(new Option("--output <format>", "text or json").choices(["text", "json"]).default("text"))
    .addHelpText("after", "\nExamples:\n  build-cli generate --spec spec.json --out generated-cli --dry-run\n  build-cli generate --spec spec.json --out generated-cli --output json")
    .action((options: GenerateOptions) => runGenerate(options));
}
