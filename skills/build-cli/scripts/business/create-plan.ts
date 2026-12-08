import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import Handlebars from "handlebars";

import type { CommandModel, OptionModel, OutputPlan, PlannedFile, SpecModel } from "./types.ts";

export function createPlan(spec: SpecModel, name: string): OutputPlan {
  const context = { ...spec, name, commands: spec.commands.map((command) => withPresentation(command, spec.rootOptions.filter((option) => option.recursive))) };
  const files = [rootFile("SKILL.md", "SKILL.md.hbs", context), rootFile("package.json", "package.json.hbs", context), rootFile("package-lock.json", "package-lock.json.hbs", context), rootFile("scripts/cli.ts", "cli.ts.hbs", context), rootFile("scripts/cli.types.ts", "cli.types.ts.hbs", context), rootFile("scripts/preflight.sh", "preflight.sh.hbs", context, true), rootFile("scripts/business/types.ts", "types.ts.hbs", context)];

  for (const command of context.commands) files.push(...commandFiles(command));
  files.push(rootFile("scripts/test/cli.test.ts", "cli.test.ts.hbs", context));

  return { name, files };
}

function commandFiles(command: PresentationCommand): PlannedFile[] {
  return [rootFile(`scripts/business/${command.name}-not-implemented.ts`, "business.command.ts.hbs", command), rootFile(`scripts/adapters/${command.name}-adapter.ts`, "adapter.command.ts.hbs", command), rootFile(`scripts/commands/${command.name}/${command.name}.types.ts`, "command.types.ts.hbs", command), rootFile(`scripts/commands/${command.name}/${command.name}.command.ts`, "command.command.ts.hbs", command), rootFile(`scripts/commands/${command.name}/${command.name}.register.ts`, "command.register.ts.hbs", command)];
}

function withPresentation(command: CommandModel, inheritedOptions: OptionModel[]): PresentationCommand {
  return { ...command, inheritedOptions, helpText: examples(command), requiresArguments: command.arguments.some((argument) => argument.required), testArguments: testArguments(command) };
}

type PresentationCommand = CommandModel & { inheritedOptions: OptionModel[]; helpText: string; requiresArguments: boolean; testArguments: string[] };

type TemplateContext = SpecModel | PresentationCommand;

function rootFile(path: string, template: string, context: TemplateContext, executable = false): PlannedFile {
  return { path, content: render(template, context), executable };
}

function render(name: string, context: TemplateContext): string {
  const source = readFileSync(join(templateDirectory(), name), "utf8");
  const template = Handlebars.compile(source, { noEscape: true });

  return template(context);
}

function templateDirectory(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "../../assets/templates");
}

function examples(command: CommandModel): string {
  const examples = command.examples.length > 0 ? command.examples : [`${command.name} --output json`];

  return `\nExamples:\n${examples.map((item) => `  ${item}`).join("\n")}`;
}

function testArguments(command: CommandModel): string[] {
  const values: string[] = [];

  for (const argument of command.arguments) if (argument.required) values.push(argument.acceptedValues[0] ?? argument.name);

  return values;
}

Handlebars.registerHelper("json", (value: string | number | boolean) => JSON.stringify(value));

Handlebars.registerHelper("pascal", (value: string) => words(value).map(capitalize).join(""));

Handlebars.registerHelper("camel", (value: string) => lower(words(value)));

Handlebars.registerHelper("optionLine", (option: OptionModel, target: string) => optionLine(option, target));

Handlebars.registerHelper("argumentLine", (argument) => argumentLine(argument));

function optionLine(option: OptionModel, target: string): string {
  const flags = JSON.stringify(flagsFor(option));
  const description = JSON.stringify(option.description || option.name);
  const choices = option.acceptedValues.length > 0 ? `.choices(${JSON.stringify(option.acceptedValues)})` : "";
  const defaultValue = option.defaultValue === undefined ? "" : `.default(${JSON.stringify(option.defaultValue)})`;
  const hidden = option.hidden ? ".hideHelp()" : "";

  return `${target}.addOption(new Option(${flags}, ${description})${choices}${defaultValue}${hidden});`;
}

function argumentLine(argument: CommandModel["arguments"][number]): string {
  const syntax = argument.required ? `<${argument.name}${argument.variadic ? "..." : ""}>` : `[${argument.name}]`;
  const choices = argument.acceptedValues.length > 0 ? `.choices(${JSON.stringify(argument.acceptedValues)})` : "";

  return `command.addArgument(new Argument(${JSON.stringify(syntax)}, ${JSON.stringify(argument.description || argument.name)})${choices});`;
}

function flagsFor(option: OptionModel): string {
  const argument = option.argumentName;
  const suffix = argument === undefined ? "" : option.required ? ` <${argument}>` : ` [${argument}]`;
  const flags = `${option.name}${suffix}`;

  return option.name.startsWith("--") ? [...option.aliases, flags].join(", ") : [flags, ...option.aliases].join(", ");
}

function words(value: string): string[] { return value.split("-"); }

function capitalize(value: string): string { return value[0].toUpperCase() + value.slice(1); }

function lower(values: string[]): string { return values.map((value, index) => index === 0 ? value : capitalize(value)).join(""); }
