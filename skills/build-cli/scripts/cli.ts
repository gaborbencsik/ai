#!/usr/bin/env node
import { Command, CommanderError } from "commander";

import { addGenerateCommand } from "./commands/generate/generate.register.ts";
import { addValidateCommand } from "./commands/validate/validate.register.ts";

export function createProgram(): Command {
  const program = new Command().name("build-cli").description("Generate safe Commander CLI skeletons from OpenCLI 0.1.")
    .showHelpAfterError().addHelpText("after", "\nRun 'build-cli <command> --help' for details.").action(() => program.outputHelp());

  program.exitOverride((error) => {
    error.exitCode = error.exitCode === 0 ? 0 : 2;
    throw error;
  });

  addValidateCommand(program);
  addGenerateCommand(program);

  return program;
}

const program = createProgram();

try {
  await program.parseAsync(process.argv);
} catch (error) {
  presentExit(error);
}

function presentExit(error: Error): void {
  if (!(error instanceof CommanderError)) return presentUnexpected(error);

  if (error.code !== "commander.helpDisplayed") console.error(`Error: ${error.message}`);
  process.exitCode = error.exitCode;
}

function presentUnexpected(error: Error): void {
  console.error(`Error: ${String(error)}`);
  process.exitCode = 1;
}
