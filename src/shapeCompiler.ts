// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * Template renderer — the v3 `SLOTS` / `BODY` / `EXAMPLE` contract for TEMPLATE
 * bodies. A TEMPLATE describes a typed record — the single shape primitive:
 * an agent binds its response shape via the `AS` operator.
 *
 * This is PARSE + RENDER only: there is NO validation and NO constraint
 * enforcement (an MCP tool validates `strict` templates later). Constraints
 * (MAX_WORDS, REGEX, number ranges, enum values) are rendered as guidance text.
 *
 * The rendered block is research-backed for Claude consumers: the literal
 * `BODY` layout the model must emit, a self-documenting field legend, and the
 * `EXAMPLE` wrapped in `<example>` tags (Anthropic's few-shot technique).
 *
 * Grammar:
 *
 *   TEMPLATE problem-line:
 *     SLOTS:
 *       name:        TEXT MAX_WORDS 3    "short label"
 *       severity:    NUMBER 0..100       "severity score"
 *       fixes:       LIST <fix>          "suggested fixes"
 *     BODY:
 *       {name} | {severity}
 *     :BODY
 *     EXAMPLE:
 *       missing meta description | 70
 *     :EXAMPLE
 *
 *   BODY and EXAMPLE are free blocks, read by no one up to their closer (src/regions.ts).
 *
 *   scalar shorthand:  TEMPLATE role-name: TEXT REGEX /^[a-z-]+$/ "kebab id"
 *
 * Types: TEXT [MAX_WORDS n | MIN_WORDS n | REGEX /p/] · NUMBER n..m / >=n / <=n
 *        · ENUM[a, b, c] · <template> · LIST <template> [range].
 * `<template>` / `LIST <template>` emit an internal `@shape(slug)` marker that
 * `resolveShapeRefs` turns into `(id)` after emission — reusing the `AS` path.
 */

import { FORMULAS, fill, refSuffix } from './formulas.js';
import { markVerbatim } from "./services/text.js";
import { getIntroByKeyword, toCanonicalKeyword } from './forceLevelConfig.js';
import { splitList } from './lists.js';
import { REGION_HEAD_RE, SLOTS_LINE, FREE_ROLE, freeLineRoles, type SlotsLine } from './regions.js';

export interface Range {
  min?: number;
  max?: number;
}

export interface Slot {
  name: string;
  optional: boolean;
  /** Human render phrase; may contain an `@shape(slug)` marker for refs. */
  typePhrase: string;
  /**
   * The TYPE expression as written in source (e.g. `ENUM[a, b]`, `TEXT MAX_WORDS 3`).
   * Machine-parseable counterpart of `typePhrase` — consumed by shapeSchema's
   * validator, never rendered.
   */
  rawType: string;
  description?: string;
  /** Slot-scoped rules, already rendered with their calibrated force-level intro. */
  rules: string[];
  /**
   * The same rules pre-render: source keyword (may be an alias like NEVER) +
   * rule text. Additive — consumed by the DocumentBuilder (TemplateBlock
   * structures them as typed directives), ignored by every renderer.
   */
  rawRules?: { keyword: string; text: string; criteria?: RuleCriteria }[];
}

/**
 * What a judge's yes and no mean for one slot rule — the `YES …` / `NO …` lines
 * written under it. Read by the judge only, never rendered.
 */
export interface RuleCriteria {
  yes?: string;
  no?: string;
}

export interface ParsedTemplate {
  slots: Slot[];
  bodyLayout: string | null;
  example: string | null;
  /** Set for the scalar shorthand (a single typed value, no SLOTS). */
  scalar: { typePhrase: string; rawType: string; description?: string } | null;
}

/** Internal marker for `<tpl>` / `LIST <tpl>`; resolved to `(id)` post-emit. */
/** A slot's name, as a SLOTS line declares it and a layout's `{slot}` reads it. */
export const SLOT_NAME = '[a-z][\\w-]*';

/** A SLOTS line: its slot's name, `?` when optional, then its type and description. */
export const SLOT_LINE_RE = new RegExp(`^(${SLOT_NAME})(\\?)?\\s*:\\s*(.+)$`);

/** A template's layout: its BODY as written — or, without one, every slot in order. */
export function templateLayout(layout: string | null | undefined, slots: readonly { name: string }[]): string {
  const templateFormulas = FORMULAS.blocks.template;
  return layout ?? slots.map(slot => fill(templateFormulas.layoutSlot, { name: slot.name })).join(templateFormulas.layoutSeparator);
}

const SHAPE_REF_RE = /@shape\(([a-z][a-z0-9_-]*)\)/g;
/** The roles of the lines of a free block no reader reads: its content and its closer. */
const READ_BY_NO_ONE: ReadonlySet<string> = new Set([FREE_ROLE.content, FREE_ROLE.closer]);
/** Author-facing marker in an EXAMPLE body composing another template's EXAMPLE verbatim. */
const EXAMPLE_REF_RE = /\{([a-z][a-z0-9_-]*)\.EXAMPLE\}/g;

// ---------------------------------------------------------------------------
// Type → human phrase (no validation; unknown forms pass through verbatim)
// ---------------------------------------------------------------------------

function formatRange(text: string): string {
  let match: RegExpMatchArray | null;
  if ((match = text.match(/^(\d+)\.\.(\d+)/))) return `${match[1]}–${match[2]}`;
  if ((match = text.match(/^>=\s*(\d+)/))) return `≥${match[1]}`;
  if ((match = text.match(/^<=\s*(\d+)/))) return `≤${match[1]}`;
  return '';
}

function formatTextConstraints(text: string): string {
  const hints: string[] = [];
  let match: RegExpMatchArray | null;
  if ((match = text.match(/MIN_WORDS\s+(\d+)/i))) hints.push(`≥${match[1]} words`);
  if ((match = text.match(/MAX_WORDS\s+(\d+)/i))) hints.push(`≤${match[1]} words`);
  if ((match = text.match(/REGEX\s+(\/.*\/)/i))) hints.push(`matching ${match[1]}`);
  return hints.join(', ');
}

function typeToPhrase(typePart: string): string {
  let match: RegExpMatchArray | null;
  if ((match = typePart.match(/^LIST\s+<([a-z][a-z0-9_-]*)>\s*(.*)$/i))) {
    const card = formatRange(match[2].trim());
    return `list of @shape(${match[1]})${card ? ` (${card})` : ''}`;
  }
  if ((match = typePart.match(/^<([a-z][a-z0-9_-]*)>$/))) return `@shape(${match[1]})`;
  if ((match = typePart.match(/^ENUM\[(.*)\]$/i))) {
    const vals = splitList(match[1]);
    return `one of: ${vals.join(', ')}`;
  }
  if ((match = typePart.match(/^NUMBER\b\s*(.*)$/i))) {
    const range = formatRange(match[1].trim());
    return `number${range ? ` (${range})` : ''}`;
  }
  if ((match = typePart.match(/^TEXT\b\s*(.*)$/i))) {
    const hints = formatTextConstraints(match[1].trim());
    return `text${hints ? ` (${hints})` : ''}`;
  }
  return typePart; // unknown — render verbatim, no error
}

/** Whether a scalar header carries a recognized type (vs prose). */
function looksTyped(typePart: string): boolean {
  return /^(TEXT|NUMBER|ENUM|LIST|<)/i.test(typePart);
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** Split a trailing `"description"` off a slot/scalar declaration. */
function splitDesc(rest: string): { typePart: string; desc?: string } {
  const match = rest.match(/^(.*?)\s*"([^"]*)"\s*$/);
  if (match) return { typePart: match[1].trim(), desc: match[2] || undefined };
  return { typePart: rest };
}

/** Remove the common leading indent from region lines and trim trailing space. */
function dedent(lines: string[]): string {
  const nonBlank = lines.filter(line => line.trim() !== '');
  if (nonBlank.length === 0) return '';
  const min = Math.min(...nonBlank.map(line => (line.match(/^\s*/) as RegExpMatchArray)[0].length));
  return lines.map(line => line.slice(min)).join('\n').replace(/\s+$/, '');
}

/** Calibrated intro for a force-level rule token (direct form or alias), or null. */
function ruleIntro(token: string): string | null {
  return getIntroByKeyword(toCanonicalKeyword(token));
}

/** A SLOTS line saying what a judge's answer means for the rule above it: `YES …` / `NO …`. */
const CRITERION_RE = /^(YES|NO)\s+(.+)$/;
/** A SLOTS line opening with a keyword-like word — a rule when the word is a force level. */
const RULE_RE = /^(!?[A-Z][A-Z0-9-]*!*)\s+(.+)$/;

/** The class of a SLOTS line (src/regions.ts): a field, a force-level rule, a YES/NO criterion — null for any other. */
export function slotsLineClass(line: string): SlotsLine | null {
  const trimmed = line.trim();
  if (SLOT_LINE_RE.test(trimmed)) return SLOTS_LINE.field;
  if (CRITERION_RE.test(trimmed)) return SLOTS_LINE.criterion;
  const rule = RULE_RE.exec(trimmed);
  return rule && ruleIntro(rule[1]) ? SLOTS_LINE.rule : null;
}

/**
 * Parse the SLOTS region. Two lexically disjoint line classes:
 *   - `lowercase-name[?]: TYPE …`  → a new slot declaration
 *   - `FORCE-LEVEL <rule>`         → a rule of the PRECEDING slot
 *   - `YES <meaning>` / `NO <meaning>` → what a judge's answer means for the
 *                                     PRECEDING rule (its criteria)
 * Attachment is by ORDER + keyword class — indentation is style, not
 * semantics, so reformatting can never re-scope a rule. A rule with no slot
 * above it, or a YES/NO with no rule above it, is a structural error and
 * throws (loud, like an unknown AS slug).
 */
function parseSlots(lines: string[]): Slot[] {
  const out: Slot[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const match = trimmed.match(SLOT_LINE_RE);
    if (match) {
      const { typePart, desc } = splitDesc(match[3].trim());
      out.push({ name: match[1], optional: match[2] === '?', typePhrase: typeToPhrase(typePart), rawType: typePart, description: desc, rules: [], rawRules: [] });
      continue;
    }
    const cm = trimmed.match(CRITERION_RE);
    if (cm) {
      const rule = out[out.length - 1]?.rawRules?.at(-1);
      if (!rule) throw new Error(`"${trimmed}" has no slot rule above it — YES and NO say what a judge's answer means for the rule above`);
      (rule.criteria ??= {})[cm[1] === 'YES' ? 'yes' : 'no'] = cm[2].trim();
      continue;
    }
    const rm = trimmed.match(RULE_RE);
    if (rm) {
      const intro = ruleIntro(rm[1]);
      if (intro) {
        const cur = out[out.length - 1];
        if (!cur) {
          throw new Error(`slot rule "${trimmed}" has no slot above it — rules attach to the preceding slot`);
        }
        cur.rules.push(`${intro} ${rm[2].trim()}`);
        cur.rawRules!.push({ keyword: rm[1], text: rm[2].trim() });
      }
    }
    // anything else: skipped silently (no lint by design; MCP validates strict templates)
  }
  return out;
}

/**
 * Parse a TEMPLATE body into its regions. Returns null when the body is neither
 * a SLOTS record nor a typed scalar — so prose templates fall back to verbatim.
 */
export function parseTemplate(body: string): ParsedTemplate | null {
  const lines = body.split('\n');
  const roles = freeLineRoles(lines);
  const regions: Record<string, string[]> = {};
  let cur: string | null = null;
  let curIndent = 0;
  for (const [index, raw] of lines.entries()) {
    const role = roles[index];
    // A free block's lines are its content, as written, up to its closer.
    if (role.role === FREE_ROLE.head) { regions[role.key] = regions[role.key] ?? []; cur = null; continue; }
    if (role.role === FREE_ROLE.content) { regions[role.key].push(raw); continue; }
    if (role.role === FREE_ROLE.closer) continue;
    // SLOTS ends where its indentation does.
    const mk = REGION_HEAD_RE.exec(raw)?.groups;
    if (mk) { cur = mk.key; curIndent = mk.margin.length; regions[cur] = regions[cur] ?? []; continue; }
    if (cur) {
      if (raw.trim() === '') { regions[cur].push(''); continue; }
      const ind = (raw.match(/^\s*/) as RegExpMatchArray)[0].length;
      if (ind > curIndent) regions[cur].push(raw);
      else cur = null;
    }
  }

  const example = regions.EXAMPLE ? dedent(regions.EXAMPLE) : null;

  if (regions.SLOTS) {
    const slots = parseSlots(regions.SLOTS);
    if (slots.length === 0) return null;
    const bodyLayout = regions.BODY ? dedent(regions.BODY) : null;
    return { slots, bodyLayout, example, scalar: null };
  }

  // Scalar shorthand: a bare TYPE on the header (`TEMPLATE name: TYPE …`) or on
  // the first content line under `TEMPLATE name:` (block form).
  const decl = scalarDecl(lines.filter((_line, index) => !READ_BY_NO_ONE.has(roles[index].role)));
  if (decl) {
    const { typePart, desc } = splitDesc(decl);
    return { slots: [], bodyLayout: null, example, scalar: { typePhrase: typeToPhrase(typePart), rawType: typePart, description: desc } };
  }
  return null;
}

/** Locate a scalar template's bare TYPE declaration, header-inline or first child line — free blocks' content aside. */
function scalarDecl(lines: string[]): string | null {
  const hdr = lines.join('\n').match(/^[ \t]*TEMPLATE\s+[^\s:]+:?[ \t]*(.+)$/m);
  if (hdr && looksTyped(hdr[1].trim())) return hdr[1].trim();
  let seenHeader = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (/^TEMPLATE\b/.test(trimmed)) { seenHeader = true; continue; }
    if (!seenHeader) continue;
    if (REGION_HEAD_RE.test(raw)) return null; // hit SLOTS/BODY/EXAMPLE before a type → not scalar
    return looksTyped(trimmed) ? trimmed : null;      // first content line under the header decides
  }
  return null;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Minimal shape of a template entry needed to compose its EXAMPLE by reference. */
export interface ExampleRefEntry {
  name: string;
  body: string;
}

/** A template's EXAMPLE by name: undefined when no such template, null when it has none. */
export type ExampleOf = (name: string) => string | null | undefined;

/**
 * Resolve `{slug.EXAMPLE}` markers — written by hand in an EXAMPLE region to
 * compose another template's EXAMPLE verbatim instead of hand-copying it
 * (single source of truth for composed examples, e.g. a list-of-rows template
 * quoting its row template's EXAMPLE). Runs at render time, before the
 * EXAMPLE is wrapped in `markVerbatim` — a later pass would never see it,
 * since verbatim content is shielded from every post-emit substitution.
 * Throws on an unknown slug, a slug with no EXAMPLE, or a reference cycle.
 */
function resolveExampleRefs(example: string, exampleOf: ExampleOf, seen: Set<string>): string {
  return example.replace(EXAMPLE_REF_RE, (_m, slug: string) => {
    if (seen.has(slug)) {
      throw new Error(`template EXAMPLE reference "{${slug}.EXAMPLE}" is circular`);
    }
    const composed = exampleOf(slug);
    if (composed === undefined) {
      throw new Error(`template EXAMPLE references unknown shape "${slug}" (no TEMPLATE with this name is imported)`);
    }
    if (!composed) {
      throw new Error(`template "${slug}" has no EXAMPLE to compose via "{${slug}.EXAMPLE}"`);
    }
    return resolveExampleRefs(composed, exampleOf, new Set(seen).add(slug));
  });
}

/** Template `name`'s EXAMPLE with every `{slug.EXAMPLE}` it holds composed in. */
export function composeExample(example: string, name: string, exampleOf: ExampleOf): string {
  return resolveExampleRefs(example, exampleOf, new Set([name]));
}

/**
 * Render a TEMPLATE body to its bundle block, or null when the body is not a
 * v3 template (caller then falls back to verbatim). Emits the literal BODY
 * layout, a field legend, and the EXAMPLE wrapped in `<example>` tags.
 *
 * `templates`, when given, is every template collected for this bundle (name +
 * raw body) — enables `{slug.EXAMPLE}` composition in this template's own
 * EXAMPLE. Omit it to render an EXAMPLE with no such refs (or leave them
 * unresolved verbatim, e.g. in isolated tests).
 */
export function renderTemplate(body: string, name: string, templates?: ExampleRefEntry[]): string | null {
  const parsed = parseTemplate(body);
  if (!parsed) return null;

  const out: string[] = [];

  if (parsed.scalar) {
    const desc = parsed.scalar.description ? ` — ${parsed.scalar.description}` : '';
    out.push(`**${name}** — ${parsed.scalar.typePhrase}${desc}`);
  } else {
    const layout = templateLayout(parsed.bodyLayout, parsed.slots);
    out.push(`Produce **${name}** by filling this layout — replace every \`{slot}\`, keep the rest verbatim:`);
    out.push('', markVerbatim(layout), '');
    out.push('Fields:');
    for (const slot of parsed.slots) {
      const opt = slot.optional ? ' *(optional)*' : '';
      const desc = slot.description ? ` — ${slot.description}` : '';
      out.push(`- **${slot.name}**${opt} — ${slot.typePhrase}${desc}`);
      for (const rule of slot.rules) out.push(`  - ${rule}`);
    }
  }

  if (parsed.example) {
    const example = templates ? composeExample(parsed.example, name, slug => {
      const ref = templates.find(entry => entry.name === slug);
      return ref ? parseTemplate(ref.body)?.example ?? null : undefined;
    }) : parsed.example;
    out.push('', '<example>', markVerbatim(example), '</example>');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Reference resolution (reused for slot `<tpl>` / `LIST <tpl>`)
// ---------------------------------------------------------------------------

interface ShapeRefCtx {
  templates: { name: string; refId?: string }[];
}

/**
 * Resolve internal `@shape(slug)` markers (emitted by the template renderer for
 * `<tpl>` / `LIST <tpl>` slots) to ``**slug** (id)`` against the bundle's
 * imported shapes. Throws on an unknown slug (a slot referencing an unimported
 * template). Runs in postProcessBody after numbering, so forward refs resolve.
 * Only matches the private `@shape(...)` token — prose `<...>` is never touched.
 */
export function resolveShapeRefs(text: string, ctx: ShapeRefCtx): string {
  const shapes = ctx.templates;
  return text.replace(SHAPE_REF_RE, (_m, slug: string) => {
    const shape = shapes.find(candidate => candidate.name === slug);
    if (!shape) {
      throw new Error(
        `template references unknown shape "${slug}" (no TEMPLATE with this name is imported)`,
      );
    }
    return `**${slug}**${refSuffix(shape.refId)}`;
  });
}
