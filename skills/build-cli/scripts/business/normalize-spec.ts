import { jsonReader } from "./json-reader.ts";
import { parseCommand } from "./parse-command.ts";
import type { CommandModel, JsonObject, JsonValue, OptionModel, Result, SpecModel } from "./types.ts";

export function normalizeSpec(root: JsonObject): Result<SpecModel> {
  if (reader.text(root, "opencli") !== "0.1") return fail("opencli must equal \"0.1\".");
  const rootCommand = reader.object(root, "command");

  if (rootCommand === undefined) return fail("command must be an object.");

  if (reader.array(rootCommand, "arguments").length > 0) return fail("Root positional arguments are unsupported.");

  if (reader.array(rootCommand, "commands").some(hasNestedCommands)) return fail("Nested commands are unsupported; only one command depth is allowed.");
  const parsedRoot = parseCommand(rootCommand);

  if (!parsedRoot.ok) return parsedRoot;
  const commands = childCommands(rootCommand);

  if (!commands.ok) return commands;
  const duplicate = duplicateOptions(parsedRoot.value.options, commands.value);

  if (duplicate !== undefined) return fail(`Duplicate or ambiguous option ${duplicate}.`);
  const reserved = reservedOption(parsedRoot.value.options, commands.value);

  if (reserved !== undefined) return fail(`Option ${reserved} conflicts with generated Commander behavior.`);
  const info = reader.object(root, "info");

  return { ok: true, value: { name: parsedRoot.value.name, description: (parsedRoot.value.description || reader.text(info, "description")) ?? "", version: reader.text(info, "version"), rootOptions: parsedRoot.value.options, commands: commands.value } };
}

const reader = jsonReader();

function childCommands(root: JsonObject): Result<CommandModel[]> {
  const names: string[] = [];
  const output: CommandModel[] = [];

  for (const value of reader.array(root, "commands")) {
    if (!reader.isObject(value)) return fail("Each command must be an object.");
    const parsed = parseCommand(value);

    if (!parsed.ok) return parsed;

    if (names.includes(parsed.value.name)) return fail(`Duplicate command ${parsed.value.name}.`);
    names.push(parsed.value.name);
    output.push(parsed.value);
  }

  return { ok: true, value: output };
}

function duplicateOptions(root: OptionModel[], commands: CommandModel[]): string | undefined {
  for (const command of commands) {
    const flags = command.options.flatMap((option) => [option.name, ...option.aliases]);

    for (const option of root) if (option.recursive && [option.name, ...option.aliases].some((flag) => flags.includes(flag))) return option.name;
  }

  return undefined;
}

function reservedOption(root: OptionModel[], commands: CommandModel[]): string | undefined {
  const rootFlags = root.flatMap(flags);

  if (rootFlags.includes("--help") || rootFlags.includes("-h")) return "--help";

  if (rootFlags.includes("--output")) return "--output";

  for (const command of commands) {
    const commandFlags = [...command.options, ...root.filter((option) => option.recursive)].flatMap(flags);

    for (const reserved of ["--help", "-h", "--output"]) if (commandFlags.includes(reserved)) return reserved;
  }

  return undefined;
}

function flags(option: OptionModel): string[] { return [option.name, ...option.aliases]; }

function hasNestedCommands(value: JsonValue): boolean {
  return reader.isObject(value) && reader.array(value, "commands").length > 0;
}

function fail(message: string): Result<never> { return { ok: false, error: { kind: "validation", message } }; }
