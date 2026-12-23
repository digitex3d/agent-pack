// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * Slot-schema compiler + validator — the enforcement side of the TEMPLATE
 * contract.
 *
 * `shapeCompiler` renders SLOTS as guidance prose for the model;
 * this module compiles the same parsed slots into a machine-checkable schema
 * and validates a concrete value against it. It is shape-agnostic by design:
 * the apx validates a program's output with it, against the contract
 * template of the compiled document (`specOfSlotType`).
 *
 * Type coverage mirrors shapeCompiler's grammar:
 *   TEXT [MIN_WORDS n | MAX_WORDS n | REGEX /p/] · NUMBER n..m / >=n / <=n
 *   · ENUM[a, b, c] · <template> · LIST <template> [range]
 * Unknown type expressions (e.g. `JSON`) validate as "any value" — the same
 * pass-through-verbatim stance shapeCompiler takes when rendering them.
 *
 * `<template>` / `LIST <template>` slots are checked as object / array +
 * cardinality, and — when the caller can resolve template names — every
 * nested object against its own template, all the way down.
 */
import { parseTemplate, type ParsedTemplate } from './shapeCompiler.js';
import type { ApSlotType, SLOT_KIND } from './apdoc/types.js';
import { addressName } from './apdoc/ids.js';
import { splitList } from './lists.js';

/** A slot's machine spec — plain data, so a compiled document carries it: a text's `regex` is the source of its pattern. Its kinds are ApSlotType's (src/apdoc/types.ts). */
export type SlotTypeSpec =
  | { kind: typeof SLOT_KIND.text; minWords?: number; maxWords?: number; regex?: string }
  | { kind: typeof SLOT_KIND.number; min?: number; max?: number }
  | { kind: typeof SLOT_KIND.enum; values: string[] }
  | { kind: typeof SLOT_KIND.shape; ref: string }
  | { kind: typeof SLOT_KIND.list; ref: string; min?: number; max?: number }
  | { kind: typeof SLOT_KIND.any; raw: string };

/** One validation failure, anchored to the offending field. */
export interface SchemaIssue {
  field: string;
  message: string;
}

interface ParsedRange {
  min?: number;
  max?: number;
}

/** Parse a range expression: `a..b`, `>=n`, `<=n`. Empty on no match. */
function parseRange(text: string): ParsedRange {
  let match: RegExpMatchArray | null;
  if ((match = text.match(/^(\d+)\.\.(\d+)/))) return { min: Number(match[1]), max: Number(match[2]) };
  if ((match = text.match(/^>=\s*(\d+)/))) return { min: Number(match[1]) };
  if ((match = text.match(/^<=\s*(\d+)/))) return { max: Number(match[1]) };
  return {};
}

/**
 * Parse a slot's raw TYPE expression into its machine spec. The regexes mirror
 * shapeCompiler's `typeToPhrase` exactly — same grammar, different output.
 */
export function parseTypeSpec(rawType: string): SlotTypeSpec {
  let match: RegExpMatchArray | null;
  if ((match = rawType.match(/^LIST\s+<([a-z][a-z0-9_-]*)>\s*(.*)$/i))) {
    return { kind: 'list', ref: match[1], ...parseRange(match[2].trim()) };
  }
  if ((match = rawType.match(/^<([a-z][a-z0-9_-]*)>$/))) return { kind: 'shape', ref: match[1] };
  if ((match = rawType.match(/^ENUM\[(.*)\]$/i))) {
    return { kind: 'enum', values: splitList(match[1]) };
  }
  if ((match = rawType.match(/^NUMBER\b\s*(.*)$/i))) {
    return { kind: 'number', ...parseRange(match[1].trim()) };
  }
  if ((match = rawType.match(/^TEXT\b\s*(.*)$/i))) {
    const rest = match[1].trim();
    const spec: SlotTypeSpec = { kind: 'text' };
    const minWords = rest.match(/MIN_WORDS\s+(\d+)/i);
    if (minWords) spec.minWords = Number(minWords[1]);
    const maxWords = rest.match(/MAX_WORDS\s+(\d+)/i);
    if (maxWords) spec.maxWords = Number(maxWords[1]);
    const regex = rest.match(/REGEX\s+\/(.*)\//i);
    if (regex) spec.regex = new RegExp(regex[1]).source;
    return spec;
  }
  return { kind: 'any', raw: rawType };
}

function wordCount(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length;
}

function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : `${typeof value} "${String(value)}"`;
}

/** A slot as the validator sees it: name, optional, resolved type spec. */
export interface SlotSpec {
  name: string;
  optional: boolean;
  spec: SlotTypeSpec;
}

/**
 * A template name → its slots, or its type when it is a scalar template
 * (`TEMPLATE check: TEXT MAX_WORDS 12`) — null when the caller cannot resolve it.
 */
export type SlotResolver = (template: string) => readonly SlotSpec[] | SlotTypeSpec | null;

/** The type of a scalar template the resolver names — null for a record template or none. */
function scalarOf(ref: string, resolve?: SlotResolver): SlotTypeSpec | null {
  const resolved = resolve?.(ref);
  return resolved && !Array.isArray(resolved) ? resolved as SlotTypeSpec : null;
}

/** The slots of a record template the resolver names — null for a scalar template or none. */
function slotsOf(ref: string, resolve?: SlotResolver): readonly SlotSpec[] | null {
  const resolved = resolve?.(ref);
  return Array.isArray(resolved) ? resolved : null;
}

/** A nested value's issues, their fields prefixed with where it sits: a scalar against its type, a record against its slots. */
function nestedIssues(at: string, value: unknown, ref: string, resolve?: SlotResolver): SchemaIssue[] {
  const scalar = scalarOf(ref, resolve);
  if (scalar) return checkSlot({ name: at, optional: false, spec: scalar }, value, resolve);
  const slots = slotsOf(ref, resolve);
  if (!slots) return [];
  return validateRecord(value, slots, resolve).map(issue => ({ ...issue, field: issue.field === '(root)' ? at : `${at}.${issue.field}` }));
}

/** Validate one field value against its slot spec. */
function checkSlot(slot: SlotSpec, value: unknown, resolve?: SlotResolver): SchemaIssue[] {
  const { spec } = slot;
  const field = slot.name;
  switch (spec.kind) {
    case 'enum': {
      if (typeof value !== 'string' || !spec.values.includes(value)) {
        return [{ field, message: `expected one of ${spec.values.join('|')}, got ${describeValue(value)}` }];
      }
      return [];
    }
    case 'number': {
      if (typeof value !== 'number' || Number.isNaN(value)) {
        return [{ field, message: `expected a number, got ${describeValue(value)}` }];
      }
      if (spec.min !== undefined && value < spec.min) {
        return [{ field, message: `expected ≥${spec.min}, got ${value}` }];
      }
      if (spec.max !== undefined && value > spec.max) {
        return [{ field, message: `expected ≤${spec.max}, got ${value}` }];
      }
      return [];
    }
    case 'text': {
      if (typeof value !== 'string') {
        return [{ field, message: `expected a string, got ${describeValue(value)}` }];
      }
      const issues: SchemaIssue[] = [];
      const words = wordCount(value);
      if (value.trim() === '') issues.push({ field, message: 'expected non-empty text' });
      if (spec.minWords !== undefined && words < spec.minWords) {
        issues.push({ field, message: `expected ≥${spec.minWords} words, got ${words}` });
      }
      if (spec.maxWords !== undefined && words > spec.maxWords) {
        issues.push({ field, message: `expected ≤${spec.maxWords} words, got ${words}` });
      }
      const pattern = spec.regex !== undefined ? new RegExp(spec.regex) : null;
      if (pattern && !pattern.test(value)) {
        issues.push({ field, message: `expected text matching ${pattern}, got "${value}"` });
      }
      return issues;
    }
    case 'shape': {
      if (scalarOf(spec.ref, resolve)) return nestedIssues(field, value, spec.ref, resolve);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [{ field, message: `expected an object (shape <${spec.ref}>), got ${describeValue(value)}` }];
      }
      return nestedIssues(field, value, spec.ref, resolve);
    }
    case 'list': {
      if (!Array.isArray(value)) {
        return [{ field, message: `expected an array (list of <${spec.ref}>), got ${describeValue(value)}` }];
      }
      if (spec.min !== undefined && value.length < spec.min) {
        return [{ field, message: `expected ≥${spec.min} items, got ${value.length}` }];
      }
      if (spec.max !== undefined && value.length > spec.max) {
        return [{ field, message: `expected ≤${spec.max} items, got ${value.length}` }];
      }
      return value.flatMap((item, index) => nestedIssues(`${field}[${index}]`, item, spec.ref, resolve));
    }
    case 'any':
      return [];
  }
}

/**
 * Validate a value against a parsed template's SLOTS record. Returns every
 * issue found (empty = valid). Fail-closed stance: unknown fields are errors,
 * not ignored — the gate exists to keep the record minable, and a silently
 * accepted stray field is schema drift.
 */
export function validateSlots(value: unknown, template: ParsedTemplate): SchemaIssue[] {
  return validateRecord(value, template.slots.map(slot => ({ name: slot.name, optional: slot.optional, spec: parseTypeSpec(slot.rawType) })));
}

/** A compiled document's slot type as a validator spec — the two are mirrors. */
export function specOfSlotType(slotType: ApSlotType): SlotTypeSpec {
  switch (slotType.kind) {
    case 'text': return { kind: 'text', minWords: slotType.minWords, maxWords: slotType.maxWords, regex: slotType.regex };
    case 'number': return { kind: 'number', min: slotType.min, max: slotType.max };
    case 'enum': return { kind: 'enum', values: slotType.values };
    case 'shape': return { kind: 'shape', ref: addressName(slotType.ref.target) };
    case 'list': return { kind: 'list', ref: addressName(slotType.ref.target), min: slotType.min, max: slotType.max };
    case 'any': return { kind: 'any', raw: slotType.raw };
  }
}

/** Compiled slots as the validator and the schema compiler read them. */
export function slotSpecsOf(slots: readonly { name: string; optional: boolean; type: ApSlotType }[]): SlotSpec[] {
  return slots.map(slot => ({ name: slot.name, optional: slot.optional, spec: specOfSlotType(slot.type) }));
}

/** Slot specs for a partial write, where no slot is required. */
export function optionalSpecs(specs: readonly SlotSpec[]): SlotSpec[] {
  return specs.map(slot => ({ ...slot, optional: true }));
}

/**
 * The core: a record against its slot specs — shared by source templates and
 * compiled documents. With `resolve`, nested templates are checked too.
 */
export function validateRecord(value: unknown, slots: readonly SlotSpec[], resolve?: SlotResolver): SchemaIssue[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [{ field: '(root)', message: `expected a JSON object, got ${describeValue(value)}` }];
  }
  const record = value as Record<string, unknown>;
  const issues: SchemaIssue[] = [];
  const known = new Set(slots.map(slot => slot.name));

  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      issues.push({ field: key, message: `unknown field (allowed: ${[...known].join(', ')})` });
    }
  }

  for (const slot of slots) {
    const fieldValue = record[slot.name];
    if (fieldValue === undefined) {
      if (!slot.optional) issues.push({ field: slot.name, message: 'required field missing' });
      continue;
    }
    issues.push(...checkSlot(slot, fieldValue, resolve));
  }
  return issues;
}

/**
 * A record's slots as JSON Schema — the grammar `validateRecord` checks, for a
 * harness that enforces the shape itself (a structured-output tool). Word
 * limits have no JSON Schema keyword: they travel in `description`. A nested
 * template the resolver cannot reach, or one already being expanded, stays a
 * plain object.
 */
export function jsonSchemaOf(slots: readonly SlotSpec[], resolve?: SlotResolver, expanding: ReadonlySet<string> = new Set()): Record<string, unknown> {
  return {
    type: 'object',
    properties: Object.fromEntries(slots.map(slot => [slot.name, slotJsonSchema(slot.spec, resolve, expanding)])),
    required: slots.filter(slot => !slot.optional).map(slot => slot.name),
    additionalProperties: false,
  };
}

function slotJsonSchema(spec: SlotTypeSpec, resolve: SlotResolver | undefined, expanding: ReadonlySet<string>): Record<string, unknown> {
  const nested = (ref: string): Record<string, unknown> => {
    const scalar = scalarOf(ref, resolve);
    if (scalar) return slotJsonSchema(scalar, resolve, expanding);
    const slots = expanding.has(ref) ? null : slotsOf(ref, resolve);
    return slots ? jsonSchemaOf(slots, resolve, new Set([...expanding, ref])) : { type: 'object' };
  };
  switch (spec.kind) {
    case 'text': {
      const words = [spec.minWords !== undefined && `≥${spec.minWords}`, spec.maxWords !== undefined && `≤${spec.maxWords}`].filter(Boolean);
      return {
        type: 'string',
        ...(spec.regex ? { pattern: spec.regex } : {}),
        ...(words.length ? { description: `${words.join(', ')} words` } : {}),
      };
    }
    case 'number': return { type: 'number', ...(spec.min !== undefined ? { minimum: spec.min } : {}), ...(spec.max !== undefined ? { maximum: spec.max } : {}) };
    case 'enum': return { type: 'string', enum: spec.values };
    case 'shape': return nested(spec.ref);
    case 'list': return { type: 'array', items: nested(spec.ref), ...(spec.min !== undefined ? { minItems: spec.min } : {}), ...(spec.max !== undefined ? { maxItems: spec.max } : {}) };
    case 'any': return {};
  }
}

/** Render issues as one actionable multi-line message (one line per issue). */
export function formatIssues(issues: SchemaIssue[]): string {
  return issues.map(issue => `${issue.field}: ${issue.message}`).join('\n');
}

/** The bodies of a template and of every template its slots reach, each once, depth first. */
export function templateClosure(name: string, templates: readonly { name: string; body: string }[], seen = new Set<string>()): string[] {
  const template = templates.find(candidate => candidate.name === name);
  if (!template || seen.has(name)) return [];
  seen.add(name);
  const parsed = parseTemplate(template.body);
  const nested = (parsed?.slots ?? []).flatMap(slot => {
    const spec = parseTypeSpec(slot.rawType);
    return spec.kind === 'shape' || spec.kind === 'list' ? templateClosure(spec.ref, templates, seen) : [];
  });
  return [template.body, ...nested];
}

/**
 * An example JSON value of a template — every slot, typed from the same
 * grammar the validator checks (text, the first enum value, the lower bound of
 * a number, a nested template, a one-item list): the shape a delegate answers in.
 */
export function jsonExample(slots: readonly SlotSpec[], resolve: SlotResolver, seen: ReadonlySet<string> = new Set()): unknown {
  const nested = (ref: string): unknown => {
    const scalar = scalarOf(ref, resolve);
    if (scalar) return value(scalar);
    const inner = seen.has(ref) ? null : slotsOf(ref, resolve);
    return inner ? jsonExample(inner, resolve, new Set([...seen, ref])) : {};
  };
  const value = (spec: SlotTypeSpec): unknown => {
    switch (spec.kind) {
      case 'text': return '…';
      case 'number': return spec.min ?? 0;
      case 'enum': return spec.values[0] ?? '';
      case 'shape': return nested(spec.ref);
      case 'list': return [nested(spec.ref)];
      case 'any': return null;
    }
  };
  return Object.fromEntries(slots.map(slot => [slot.name, value(slot.spec)]));
}
