import { readFileSync } from "node:fs";

import type { JsonObject, JsonValue, Result } from "./types.ts";

export function readSpec(path: string): Result<JsonObject> {
  try {
    const text = readFileSync(path, "utf8");
    const value: JsonValue = JSON.parse(text);

    if (!isObject(value)) return failure("input", "The specification root must be a JSON object.");

    return { ok: true, value };
  } catch {
    return failure("input", `Cannot read valid JSON from --spec ${path}.`);
  }
}

function isObject(value: JsonValue): value is JsonObject {
  return Object.prototype.toString.call(value) === "[object Object]";
}

function failure(kind: "input", message: string): Result<JsonObject> {
  return { ok: false, error: { kind, message } };
}
