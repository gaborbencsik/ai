import { jsonReader } from "./json-reader.ts";
import type { ArgumentModel, CommandModel, JsonObject, JsonValue, OptionModel, Result } from "./types.ts";

export function parseCommand(value: JsonObject): Result<CommandModel> {
  const name = reader.text(value, "name");

  if (name === undefined || !safeName(name)) return fail("Command has an unsafe name.");
  const argumentsResult = argumentsFor(value, `command ${name}`, true);

  if (!argumentsResult.ok) return argumentsResult;
  const optionsResult = options(value, `command ${name}`);

  if (!optionsResult.ok) return optionsResult;
  const aliases = reader.strings(value, "aliases");

  if (aliases.some((alias) => !safeName(alias))) return fail(`Command ${name} has an unsafe alias.`);

  return { ok: true, value: { name, aliases, description: reader.text(value, "description") ?? "", examples: reader.strings(value, "examples"), hidden: reader.bool(value, "hidden"), arguments: argumentsResult.value, options: optionsResult.value } };
}

const reader = jsonReader();

function options(value: JsonObject, owner: string): Result<OptionModel[]> {
  const result: OptionModel[] = [];
  const seen: string[] = [];

  for (const entry of reader.array(value, "options")) {
    if (!reader.isObject(entry)) return fail(`${owner} has a non-object option.`);
    const option = optionModel(entry, owner);

    if (!option.ok) return option;

    for (const flag of [option.value.name, ...option.value.aliases]) {
      if (seen.includes(flag)) return fail(`${owner} repeats option ${flag}.`);
      seen.push(flag);
    }

    result.push(option.value);
  }

  return { ok: true, value: result };
}

function optionModel(value: JsonObject, owner: string): Result<OptionModel> {
  const name = reader.text(value, "name");

  if (name === undefined || !flag(name)) return fail(`${owner} has an unsafe option name.`);
  const args = argumentsFor(value, `option ${name}`, false);

  if (!args.ok) return args;

  if (args.value.length > 1 || args.value[0]?.variadic) return fail(`Option ${name} must have zero or one non-variadic argument.`);
  const aliases = reader.strings(value, "aliases");

  if (aliases.some((alias) => !flag(alias))) return fail(`Option ${name} has an unsafe alias.`);
  const negatable = metadata(value, "x-negatable") === true;

  if (negatable && (args.value.length > 0 || !name.startsWith("--no-"))) return fail(`Option ${name} has unsafe x-negatable metadata.`);
  const defaultValue = metadata(value, "x-default");

  if (!reader.primitive(defaultValue) && defaultValue !== undefined) return fail(`Option ${name} has an unsupported x-default value.`);
  const argument = args.value[0] ?? emptyArgument();
  const acceptedValues = reader.strings(value, "acceptedValues");

  return { ok: true, value: { ...argument, name, argumentName: args.value[0]?.name, description: reader.text(value, "description") ?? argument.description, acceptedValues: acceptedValues.length > 0 ? acceptedValues : argument.acceptedValues, aliases, hidden: reader.bool(value, "hidden"), recursive: reader.bool(value, "recursive"), defaultValue } };
}

function argumentsFor(value: JsonObject, owner: string, allowVariadic: boolean): Result<ArgumentModel[]> {
  const result: ArgumentModel[] = [];
  let optional = false;

  for (const entry of reader.array(value, "arguments")) {
    if (!reader.isObject(entry)) return fail(`${owner} has a non-object argument.`);
    const parsed = argument(entry, owner, allowVariadic);

    if (!parsed.ok) return parsed;

    if (optional) return fail(`${owner} has a required argument after an optional argument.`);
    optional = !parsed.value.required || parsed.value.variadic;
    result.push(parsed.value);
  }

  return { ok: true, value: result };
}

function argument(value: JsonObject, owner: string, allowVariadic: boolean): Result<ArgumentModel> {
  const name = reader.text(value, "name");

  if (name === undefined || !safeName(name)) return fail(`${owner} has an unsafe argument name.`);
  const arity = reader.object(value, "arity");
  const minimum = reader.number(arity, "minimum") ?? (reader.bool(value, "required") ? 1 : 0);
  const maximum = reader.number(arity, "maximum") ?? (arity === undefined ? 1 : undefined);

  if (minimum < 0 || maximum !== undefined && (maximum < minimum || maximum > 1)) return fail(`Argument ${name} has unsupported arity.`);
  const variadic = maximum === undefined && minimum > 0;

  if (variadic && !allowVariadic) return fail(`Option argument ${name} cannot be variadic.`);

  if (maximum === undefined && minimum === 0) return fail(`Argument ${name} has ambiguous arity.`);

  return { ok: true, value: { name, required: minimum > 0, variadic, acceptedValues: reader.strings(value, "acceptedValues"), description: reader.text(value, "description") ?? "" } };
}

function metadata(value: JsonObject, name: string): JsonValue | undefined {
  for (const entry of reader.array(value, "metadata")) if (reader.isObject(entry) && reader.text(entry, "name") === name) return entry.value;

  return undefined;
}

function safeName(value: string): boolean { return /^[a-z][a-z0-9-]*$/.test(value); }

function flag(value: string): boolean { return /^--?[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(value); }

function emptyArgument(): ArgumentModel { return { name: "", required: false, variadic: false, acceptedValues: [], description: "" }; }

function fail(message: string): Result<never> { return { ok: false, error: { kind: "validation", message } }; }
