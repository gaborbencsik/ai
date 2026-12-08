export type DomainError = {
  kind: "input" | "validation" | "output";
  message: string;
};

export type Result<Value> = { ok: true; value: Value } | { ok: false; error: DomainError };

export type Metadata = { name: string; value: JsonValue };

export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];

export type JsonObject = { [key: string]: JsonValue };

export type ArgumentModel = {
  name: string;
  required: boolean;
  variadic: boolean;
  acceptedValues: string[];
  description: string;
};

export type OptionModel = ArgumentModel & {
  name: string;
  argumentName?: string;
  aliases: string[];
  hidden: boolean;
  recursive: boolean;
  defaultValue?: string | number | boolean;
};

export type CommandModel = {
  name: string;
  aliases: string[];
  description: string;
  examples: string[];
  hidden: boolean;
  arguments: ArgumentModel[];
  options: OptionModel[];
};

export type SpecModel = {
  name: string;
  description: string;
  version?: string;
  rootOptions: OptionModel[];
  commands: CommandModel[];
};

export type PlannedFile = { path: string; content: string; executable: boolean };

export type OutputPlan = { name: string; files: PlannedFile[] };
