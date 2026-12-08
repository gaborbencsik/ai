import type { JsonObject, JsonValue } from "./types.ts";

export type JsonReader = {
  object: (value: JsonObject | undefined, key: string) => JsonObject | undefined;
  array: (value: JsonObject, key: string) => JsonValue[];
  text: (value: JsonObject | undefined, key: string) => string | undefined;
  number: (value: JsonObject | undefined, key: string) => number | undefined;
  bool: (value: JsonObject, key: string) => boolean;
  strings: (value: JsonObject, key: string) => string[];
  isObject: (value: JsonValue) => value is JsonObject;
  primitive: (value: JsonValue | undefined) => value is string | number | boolean;
};

export function jsonReader(): JsonReader {
  return { object, array, text, number, bool, strings, isObject, primitive };
}

function object(value: JsonObject | undefined, key: string): JsonObject | undefined {
  const item = value?.[key];

  return item !== undefined && isObject(item) ? item : undefined;
}

function array(value: JsonObject, key: string): JsonValue[] {
  const item = value[key];

  return Array.isArray(item) ? item : [];
}

function text(value: JsonObject | undefined, key: string): string | undefined {
  const item = value?.[key];

  return isString(item) ? item : undefined;
}

function number(value: JsonObject | undefined, key: string): number | undefined {
  const item = value?.[key];

  return isNumber(item) ? item : undefined;
}

function bool(value: JsonObject, key: string): boolean { return value[key] === true; }

function strings(value: JsonObject, key: string): string[] { return array(value, key).filter(isString); }

function isObject(value: JsonValue): value is JsonObject { return Object.prototype.toString.call(value) === "[object Object]"; }

function isString(value: JsonValue): value is string { return Object.prototype.toString.call(value) === "[object String]"; }

function isNumber(value: JsonValue): value is number { return Object.prototype.toString.call(value) === "[object Number]"; }

function primitive(value: JsonValue | undefined): value is string | number | boolean { return isString(value) || isNumber(value) || value === true || value === false; }
