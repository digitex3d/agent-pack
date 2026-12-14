// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/** The project files an adapter keeps beside others' keys — a settings file read as a JSON object, a file written only when it changed. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const ENCODING = 'utf-8';

/** The indent of a JSON file an adapter writes. */
const JSON_INDENT = 2;

export type JsonObject = Record<string, unknown>;

/** A JSON file, parsed — null when it is missing; throws when it is not a JSON object. */
export function readJsonObject(file: string): JsonObject | null {
  if (!existsSync(file)) return null;
  const parsed: unknown = JSON.parse(readFileSync(file, ENCODING));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed as JsonObject;
}

/** A JSON object as an adapter writes it: indented, one newline at the end. */
export function jsonText(value: JsonObject): string {
  const text = JSON.stringify(value, null, JSON_INDENT);
  return `${text}\n`;
}

/** Write `text` to `file`, its folders made, when the file does not already hold it. Says whether it wrote. */
export function writeWhenChanged(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, ENCODING) === text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return true;
}
