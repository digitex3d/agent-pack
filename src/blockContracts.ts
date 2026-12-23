// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The block contracts — what each block of the language holds, and how often.
 * They are data: src/config/blocks.json says them, this module reads the file
 * into the form the lint enforces (`validateBlockContracts`, `checkBlockContract`
 * in src/lint.ts). Adding a block kind, or a line to one, is an entry there —
 * never lint logic written by hand.
 */
import { DIMENSION_LINES, DOMAIN_LINES, type Keyword } from './lexer.js';
import { ACTION_VERBS } from './actionVerbs.js';
import { getFamilyBases } from './forceLevelConfig.js';
import { TEMPLATE_REGIONS } from './regions.js';
import { FORMULAS, fill } from './formulas.js';
import BLOCKS_JSON from './config/blocks.json' with { type: 'json' };

export interface BlockContract {
  /** Keywords admitted as direct children of this block. */
  allows: readonly Keyword[];
  /** Every keyword listed here must appear at least once in the block. */
  requiresAll?: readonly Keyword[];
  /** At least one of these must appear (logical OR). */
  requiresAnyOf?: readonly Keyword[];
  /** Keywords whose occurrence count must not exceed 1. */
  unique?: readonly Keyword[];
  /**
   * Forbidden child keywords that belong to the bound ROLE, not this block.
   * Always disjoint from `allows` (a keyword is either admitted or an identity
   * keyword, never both), so this is the single declaration of which rejections
   * carry the "declare it in the role" hint instead of the generic message —
   * the lint reads it instead of re-listing the same keywords.
   */
  identityKeywords?: readonly Keyword[];
  /**
   * Children that open a conditional branch of this block (IF and its ELSE, or
   * an UNTIL loop). A branch is admitted like any allowed child, may hold only
   * `allows` — plus further branches when `nests` is set — and is transparent:
   * what it holds, at any depth, counts as this block's own children, so a
   * block whose required lines all sit under an IF or an UNTIL still has them.
   */
  branches?: { keywords: readonly Keyword[]; allows: readonly Keyword[]; nests?: boolean };
  /**
   * Why a keyword (by family base) is left out of `allows` — appended to its
   * "not allowed" error, in this block and in its branches.
   */
  excluded?: Partial<Record<Keyword, string>>;
  /**
   * The regions it holds — nested blocks of the author's text (a store's
   * SLOTS: TEMPLATE_REGIONS, src/regions.ts), never read as lines. Any other nested block opens on a line the
   * contract must allow, and its keyword lines are held to the contract too.
   */
  regions?: readonly string[];
}

/** How often a line stands in its block: the least and the most (null: any number). */
interface Count { min: number; max: number | null }

/** The counts blocks.json writes. */
const COUNTS: Record<string, Count> = {
  '1': { min: 1, max: 1 },
  '0..1': { min: 0, max: 1 },
  '1..': { min: 1, max: null },
  '0..': { min: 0, max: null },
};

/** A set of blocks.json: its words, the words of another set less some, or the families a block admits. */
type RawSet = readonly string[] | { of: string; without: readonly string[] } | { familiesOf: string };

/** A block as blocks.json writes it — the file's `$comment` says what each field means. */
interface RawBlock {
  $comment?: string;
  extends?: string;
  children: Record<string, string>;
  atLeastOne?: readonly string[];
  regions?: readonly string[];
  branches?: { keywords: readonly string[]; nests?: boolean };
  excluded?: Record<string, string>;
  belongsToRole?: readonly string[];
}

interface RawBlocks {
  reasons: Record<string, string>;
  sets: Record<string, RawSet | string>;
  blocks: Record<string, RawBlock>;
  bodies: Record<string, RawBlock | string>;
}

/** A block read: its contract, and what a block that extends it starts from. */
interface Built {
  contract: BlockContract;
  counts: ReadonlyMap<string, Count>;
  raw: RawBlock;
}

const RAW = BLOCKS_JSON as unknown as RawBlocks;
const RAW_FIELDS = new Set(['$comment', 'extends', 'children', 'atLeastOne', 'regions', 'branches', 'excluded', 'belongsToRole']);
const COMMENT = '$comment';
const SET_MARK = '@';
const FAMILIES = 'families';
const SAY = FORMULAS.messages.blockSchema;

/** The sets the code owns — a list written once, where the code that reads it lives. */
const CODE_SETS: Record<string, readonly string[]> = {
  actionVerbs: ACTION_VERBS,
  dimensionLines: DIMENSION_LINES,
  domainLines: DOMAIN_LINES,
  templateRegions: TEMPLATE_REGIONS,
};

/** A mistake in blocks.json itself: the build stops on it, naming the place. */
function schemaError(where: string, what: string): never {
  throw new Error(fill(SAY.at, { where, what }));
}

/** Every force-level family base, less the words a block's `excluded` names. */
function familiesOf(where: string, excluded: Record<string, string> = {}): string[] {
  const reason = Object.values(excluded).find(id => !(id in RAW.reasons));
  if (reason !== undefined) schemaError(where, fill(SAY.noReason, { reason }));
  return getFamilyBases().filter(base => !(base in excluded));
}

/** The words a set stands for; `families` is the block's own (`@families`). */
function setWords(where: string, name: string, families: readonly string[]): string[] {
  if (name === FAMILIES) return [...families];
  if (name in CODE_SETS) return [...CODE_SETS[name]];
  const set = RAW.sets[name];
  const at = `sets.${name}`;
  if (set === undefined || typeof set === 'string') return schemaError(where, fill(SAY.noSet, { name }));
  if ('familiesOf' in set) {
    const block = RAW.blocks[set.familiesOf] as RawBlock | undefined;
    return block ? familiesOf(at, block.excluded) : schemaError(at, fill(SAY.noBlock, { block: set.familiesOf }));
  }
  if ('of' in set) return wordsOf(at, [set.of], families).filter(word => !set.without.includes(word));
  return wordsOf(at, set, families);
}

/** A list of words and sets, as the words it stands for, in order. */
function wordsOf(where: string, list: readonly string[], families: readonly string[]): string[] {
  return list.flatMap(item => (item.startsWith(SET_MARK) ? setWords(where, item.slice(SET_MARK.length), families) : [item]));
}

/** A block's lines with how often each stands, in order: its base's first, a word named again only changing its count. */
function childCounts(where: string, raw: RawBlock, families: readonly string[], base: ReadonlyMap<string, Count>): Map<string, Count> {
  const counts = new Map(base);
  for (const [key, written] of Object.entries(raw.children)) {
    const count = COUNTS[written] as Count | undefined;
    if (!count) return schemaError(where, fill(SAY.badCount, { key, count: written, counts: Object.keys(COUNTS).join(', ') }));
    for (const word of wordsOf(where, [key], families)) counts.set(word, count);
  }
  return counts;
}

/** The block a block extends — one written before it. */
function baseOf(where: string, raw: RawBlock, built: ReadonlyMap<string, Built>): Built | undefined {
  if (raw.extends === undefined) return undefined;
  return built.get(raw.extends) ?? schemaError(where, fill(SAY.badExtends, { base: raw.extends }));
}

/** The words of `counts` whose count passes `test`, in order — absent when none does. */
function counted(counts: ReadonlyMap<string, Count>, test: (count: Count) => boolean): { words?: string[] } {
  const words = [...counts].filter(([, count]) => test(count)).map(([word]) => word);
  return words.length > 0 ? { words } : {};
}

/** What a contract holds beside its lines and their counts: the fields blocks.json writes as they are, their sets spelled out. */
function fieldsOf(raw: RawBlock, allows: readonly string[], words: (list: readonly string[]) => string[]): Partial<BlockContract> {
  return {
    ...(raw.atLeastOne && { requiresAnyOf: words(raw.atLeastOne) }),
    ...(raw.belongsToRole && { identityKeywords: raw.belongsToRole }),
    ...(raw.branches && { branches: { keywords: raw.branches.keywords, allows, ...(raw.branches.nests && { nests: true }) } }),
    ...(raw.excluded && { excluded: Object.fromEntries(Object.entries(raw.excluded).map(([word, reason]) => [word, RAW.reasons[reason]])) }),
    ...(raw.regions && { regions: words(raw.regions) }),
  };
}

/** One block of blocks.json as the contract the lint enforces. */
function contractOf(where: string, written: RawBlock, built: ReadonlyMap<string, Built>): Built {
  const unknown = Object.keys(written).find(field => !RAW_FIELDS.has(field));
  if (unknown !== undefined) schemaError(where, fill(SAY.unknownField, { field: unknown }));
  const base = baseOf(where, written, built);
  const raw: RawBlock = { ...base?.raw, ...written };
  const families = familiesOf(where, raw.excluded);
  const counts = childCounts(where, written, families, base?.counts ?? new Map<string, Count>());
  const allows = [...counts.keys()];
  const { words: requiresAll } = counted(counts, count => count.min > 0);
  const { words: unique } = counted(counts, count => count.max === 1);
  const contract: BlockContract = {
    allows,
    ...(requiresAll && { requiresAll }),
    ...(unique && { unique }),
    ...fieldsOf(raw, allows, list => wordsOf(where, list, families)),
  };
  return { contract, counts, raw };
}

/** Every block of one chapter of blocks.json (`blocks`, `bodies`) as its contract, in the order written. */
function contractsOf(chapter: 'blocks' | 'bodies'): Record<string, BlockContract> {
  const built = new Map<string, Built>();
  for (const [key, raw] of Object.entries(RAW[chapter])) {
    if (key !== COMMENT && typeof raw !== 'string') built.set(key, contractOf(`${chapter}.${key}`, raw, built));
  }
  return Object.fromEntries([...built].map(([key, { contract }]) => [key, contract]));
}

/**
 * The contracts, by the keyword that opens the block. The lint reads this map
 * to enforce every structural rule generically; a plugin adds its own block's
 * (src/pluginLoader.ts).
 */
export const BLOCK_CONTRACTS: Record<string, BlockContract> = contractsOf('blocks');

/** What a `VAR <name>:` block holds — no entry of BLOCK_CONTRACTS: the vocabulary check applies it to every line under the head. */
export const VAR_BLOCK: BlockContract = contractsOf('bodies').VAR;
