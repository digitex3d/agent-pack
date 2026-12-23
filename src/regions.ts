// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The regions of a template's text — SLOTS, BODY, EXAMPLE — as src/config/blocks.json
 * declares them (its `regions` chapter), and the one scanner of free blocks.
 *
 * A free block (`content: "free"`) is read by no one: from its head (`BODY:`) to
 * its closer (`:BODY`, alone on a line at exactly the head's indentation) every
 * line is content, whatever it holds. `freeLineRoles` says which line is which;
 * the lexer and the raw-text readers (parseTemplate) both ask it, so a line is
 * content for all of them or for none.
 *
 * This module reads JSON only — blocks.json, and its messages through
 * src/formulas.ts — never the code: the lexer imports it, and
 * src/blockContracts.ts — which imports the lexer — reads the same blocks.json.
 */
import BLOCKS_JSON from './config/blocks.json' with { type: 'json' };
import { FORMULAS, fill } from './formulas.js';

const SAY = FORMULAS.messages.blockSchema;
/** The chapter of blocks.json this module reads. */
const REGIONS_CHAPTER = 'regions';

/** What a region's lines are: `free` read by no one, `slots` a record's fields. */
const CONTENT = { free: 'free', slots: 'slots' } as const;
type Content = typeof CONTENT[keyof typeof CONTENT];

/** The classes of a SLOTS line `beneath` names: a field, a force-level rule, a YES/NO criterion. */
export const SLOTS_LINE = { field: 'field', rule: 'rule', criterion: 'criterion' } as const;
export type SlotsLine = typeof SLOTS_LINE[keyof typeof SLOTS_LINE];

interface RegionSpec {
  content: Content;
  /** The lines a line of the region may hold indented beneath it with no colon, by class. */
  beneath?: Partial<Record<SlotsLine, readonly SlotsLine[]>>;
}

const COMMENT = '$comment';
/** The fields a region takes, the contents it may have and the classes of a SLOTS line — what the chapter is held to. */
const REGION_FIELDS: readonly string[] = ['content', 'beneath'];
const CONTENTS: readonly string[] = Object.values(CONTENT);
const SLOTS_LINES: readonly string[] = Object.values(SLOTS_LINE);

/** A mistake in the `regions` chapter itself: the build stops on it, naming the region. */
function chapterError(region: string, what: string): never {
  throw new Error(fill(SAY.at, { where: `${REGIONS_CHAPTER}.${region}`, what }));
}

/** The first name in a region's `beneath` — a line's class, or one it holds — that is no class of a SLOTS line. */
function unknownSlotsLine(beneath: unknown): string | undefined {
  if (beneath === undefined) return undefined;
  if (typeof beneath !== 'object' || beneath === null) return String(beneath);
  const holdings = Object.entries(beneath);
  const named = holdings.flatMap(([parent, held]) => [parent, ...(Array.isArray(held) ? held.map(String) : [String(held)])]);
  return named.find(line => !SLOTS_LINES.includes(line));
}

/** One region as blocks.json writes it, checked where it enters the code: its fields, its content, its `beneath`. */
function regionSpecOf(key: string, written: unknown): RegionSpec {
  if (typeof written !== 'object' || written === null || Array.isArray(written)) return chapterError(key, SAY.notRegion);
  const fields = Object.keys(written);
  const unknownField = fields.find(field => !REGION_FIELDS.includes(field));
  if (unknownField !== undefined) chapterError(key, fill(SAY.unknownRegionField, { field: unknownField, fields: REGION_FIELDS.join(', ') }));
  const { content, beneath } = written as { content?: unknown; beneath?: unknown };
  if (typeof content !== 'string' || !CONTENTS.includes(content)) {
    chapterError(key, fill(SAY.badContent, { content: String(content), contents: CONTENTS.join(', ') }));
  }
  const unknownLine = unknownSlotsLine(beneath);
  if (unknownLine !== undefined) chapterError(key, fill(SAY.badSlotsLine, { line: unknownLine, classes: SLOTS_LINES.join(', ') }));
  return written as RegionSpec;
}

/** The `regions` chapter as blocks.json writes it: a region's spec by its key, and the chapter's own comment. */
const regionsChapter = (BLOCKS_JSON as unknown as { regions?: Record<string, unknown> }).regions ?? {};
const chapterEntries = Object.entries(regionsChapter);
const regionEntries = chapterEntries.filter(([key]) => key !== COMMENT);
const REGIONS: [string, RegionSpec][] = regionEntries.map(([key, written]) => [key, regionSpecOf(key, written)]);

/** Every region of a template's text, in the order blocks.json writes them. */
export const TEMPLATE_REGIONS: readonly string[] = REGIONS.map(([key]) => key);
/** The free blocks: BODY and EXAMPLE. */
const freeRegions = REGIONS.filter(([, spec]) => spec.content === CONTENT.free);
export const FREE_BLOCKS: readonly string[] = freeRegions.map(([key]) => key);
const SLOTS_ENTRY = REGIONS.find(([, spec]) => spec.content === CONTENT.slots);
if (!SLOTS_ENTRY) throw new Error(fill(SAY.at, { where: REGIONS_CHAPTER, what: SAY.noSlotsRegion }));
/** The region of a record's fields. */
export const SLOTS_REGION: string = SLOTS_ENTRY[0];
const SLOTS_BENEATH = SLOTS_ENTRY[1].beneath ?? {};

/** Whether a SLOTS line of class `parent` may hold a line of class `child` indented beneath it. */
export function slotsLineHolds(parent: SlotsLine, child: SlotsLine): boolean {
  return SLOTS_BENEATH[parent]?.includes(child) ?? false;
}

/** The head line of one of the regions `keys` — `BODY:` — its margin and key named. */
function regionHeadPattern(keys: readonly string[]): RegExp {
  return new RegExp(`^(?<margin>[ \\t]*)(?<key>${keys.join('|')}):\\s*$`);
}

/** The head line of any region of a template's text: `SLOTS:`, `BODY:`, `EXAMPLE:`. */
export const REGION_HEAD_RE = regionHeadPattern(TEMPLATE_REGIONS);
const FREE_HEAD_RE = regionHeadPattern(FREE_BLOCKS);
const FREE_CLOSER_RE = new RegExp(`^(?<margin>[ \\t]*):(?<key>${FREE_BLOCKS.join('|')})\\s*$`);

/** What a line is to the free blocks of its text: outside them, a head, content, a closer, or a closer with no head. */
export const FREE_ROLE = { outside: 'outside', head: 'head', content: 'content', closer: 'closer', stray: 'stray' } as const;

/** What a line is to the free blocks of its text. */
export type FreeLineRole =
  | { role: typeof FREE_ROLE.outside }
  /** A free block's head; `closed` false when no closer follows — its content then ends where today's indentation says. */
  | { role: typeof FREE_ROLE.head; key: string; closed: boolean }
  | { role: typeof FREE_ROLE.content; key: string; headIndent: number }
  | { role: typeof FREE_ROLE.closer; key: string; headIndent: number }
  /** A closer outside any free block. */
  | { role: typeof FREE_ROLE.stray; key: string };

/** A head or a closer as written: its margin and its key — null for any other line. */
function freeMark(pattern: RegExp, line: string): { margin: string; key: string } | null {
  const groups = pattern.exec(line)?.groups;
  return groups ? { margin: groups.margin, key: groups.key } : null;
}

/** A line's indentation: its leading spaces and tabs — the lexer's measure of every line. */
const MARGIN_RE = /^[ \t]*/;

/** The width of a line's indentation, spaces and tabs (a tab counts 1) — what the lexer calls a token's indent. */
export function marginOf(line: string): number {
  return MARGIN_RE.exec(line)?.[0].length ?? 0;
}

/**
 * The line that closes the head `key` written with `margin`, from `from` on — -1
 * when none comes before the same head again (an unclosed head never takes the
 * closer of the next one).
 */
function closerOf(lines: readonly string[], from: number, key: string, margin: string): number {
  const same = (mark: { margin: string; key: string } | null): boolean => mark?.key === key && mark.margin === margin;
  for (let index = from; index < lines.length; index++) {
    if (same(freeMark(FREE_CLOSER_RE, lines[index]))) return index;
    if (same(freeMark(FREE_HEAD_RE, lines[index]))) return -1;
  }
  return -1;
}

/** Where an unclosed head's content ends: before the first line, blank aside, no deeper than its head. */
function indentedExtent(lines: readonly string[], from: number, headIndent: number): number {
  let end = from;
  for (let index = from; index < lines.length; index++) {
    if (lines[index].trim() === '') continue;
    if (marginOf(lines[index]) <= headIndent) break;
    end = index + 1;
  }
  return end;
}

/**
 * Each line's role among the free blocks of `lines`. A head with its closer
 * holds every line between them as content; a head with none holds, as content,
 * the lines indented deeper than it (the extent before closers existed) — so its
 * one error is the missing closer, never its content read as language.
 */
export function freeLineRoles(lines: readonly string[]): FreeLineRole[] {
  const roles: FreeLineRole[] = [];
  let index = 0;
  while (index < lines.length) {
    const head = freeMark(FREE_HEAD_RE, lines[index]);
    if (!head) {
      const stray = freeMark(FREE_CLOSER_RE, lines[index]);
      roles.push(stray ? { role: FREE_ROLE.stray, key: stray.key } : { role: FREE_ROLE.outside });
      index++;
      continue;
    }
    const { margin, key } = head;
    const closer = closerOf(lines, index + 1, key, margin);
    const end = closer === -1 ? indentedExtent(lines, index + 1, margin.length) : closer;
    roles.push({ role: FREE_ROLE.head, key, closed: closer !== -1 });
    for (let content = index + 1; content < end; content++) roles.push({ role: FREE_ROLE.content, key, headIndent: margin.length });
    if (closer !== -1) roles.push({ role: FREE_ROLE.closer, key, headIndent: margin.length });
    index = closer === -1 ? end : closer + 1;
  }
  return roles;
}

/**
 * `text` with a closer written for every free block that has none — the
 * migration to closers. Where today's indentation ends the block, after its
 * last line that is not blank, at its head's indentation. A closed block, and
 * whatever a free block holds (a nested example's heads), is left as it is.
 * `closed`: the 1-based line of each head given its closer, in `text`.
 */
export function closeFreeBlocks(text: string): { text: string; closed: { line: number; key: string }[] } {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const roles = freeLineRoles(lines);
  const closed: { line: number; key: string }[] = [];
  const inserts: { at: number; line: string }[] = [];
  roles.forEach((role, index) => {
    if (role.role !== FREE_ROLE.head || role.closed) return;
    const margin = lines[index].slice(0, marginOf(lines[index]));
    inserts.push({ at: indentedExtent(lines, index + 1, margin.length), line: `${margin}:${role.key}` });
    closed.push({ line: index + 1, key: role.key });
  });
  for (const insert of inserts.reverse()) lines.splice(insert.at, 0, insert.line);
  return { text: lines.join(newline), closed };
}

/**
 * For each line of a free block's content (by its 0-based index in `lines`), the
 * most columns a dedent may take from it: the common margin of its block's
 * content. A dedent of the text around takes no more, so the content is handed
 * on as written, its own margin aside — a line at column 0 included.
 */
export function freeContentMargins(lines: readonly string[]): Map<number, number> {
  const roles = freeLineRoles(lines);
  const margins = new Map<number, number>();
  let block: number[] = [];
  const close = (): void => {
    const written = block.filter(index => lines[index].trim() !== '');
    const margin = written.length ? Math.min(...written.map(index => marginOf(lines[index]))) : 0;
    for (const index of block) margins.set(index, margin);
    block = [];
  };
  roles.forEach((role, index) => {
    if (role.role === FREE_ROLE.content) block.push(index);
    else if (block.length) close();
  });
  if (block.length) close();
  return margins;
}

/** A run of two empty lines or more — cut to one outside free blocks. */
const BLANK_RUN_RE = /\n{3,}/g;
const ONE_BLANK_LINE = '\n\n';

/**
 * `text` with every run of empty lines cut to one — but a run inside a free
 * block, which is content, kept as written.
 */
export function collapseBlankRuns(text: string): string {
  if (!text.includes(`${ONE_BLANK_LINE}\n`)) return text;
  const lines = text.split('\n');
  const roles = freeLineRoles(lines);
  return text.replace(BLANK_RUN_RE, (run, offset: number) => {
    const first = text.slice(0, offset).split('\n').length;   // the 0-based index of the run's first empty line
    const empties = roles.slice(first, first + run.length - 1);
    return empties.some(role => role.role === FREE_ROLE.content) ? run : ONE_BLANK_LINE;
  });
}

/** The index of the first line of `lines` matching `pattern` outside a free block's content — -1 when none. */
export function firstLineOutsideFree(lines: readonly string[], pattern: RegExp): number {
  const roles = freeLineRoles(lines);
  return lines.findIndex((line, index) => roles[index].role !== FREE_ROLE.content && pattern.test(line));
}

/**
 * How many columns a dedent by `margin` takes from line `index`: all of them,
 * but no more than a free block's own margin from its content (freeContentMargins).
 */
export function dedentWidth(margin: number, index: number, freeMargins: ReadonlyMap<number, number>): number {
  return Math.min(margin, freeMargins.get(index) ?? margin);
}
