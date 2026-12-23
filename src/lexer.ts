// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * Indent-aware line lexer for `.ap` source files.
 *
 * The DSL is line-oriented: every meaningful unit fits on one line, and scope
 * is established by leading whitespace (Python-style). The lexer therefore
 * emits one token per line, classified by kind and carrying:
 *   - precise position (line, col, indent)
 *   - the matched keyword and its post-keyword content (when applicable)
 *   - the original raw line (for error messages and round-tripping)
 *
 * The lexer is intentionally permissive: it does not validate context (e.g.
 * "ALWAYS is only allowed in policies"). Validation is the job of the
 * downstream consumer (linter, parser).
 */

// Safe to import here: desugar.ts uses only `import type` from lexer.ts,
// which TypeScript erases at compile time. The runtime dependency graph is
// strictly one-directional: lexer.js → desugar.js (no back-edge).
import { desugar } from './desugar.js';
import { getFamilyBases, getAliasNames, splitBangs, } from './forceLevelConfig.js';
import { getLifecycleAliases } from './lifecycleConfig.js';
import { CHECK_KINDS, MAX_CHECK_LEVEL, type CheckKind } from './check.js';
import { splitExecutorMark } from './executor.js';
import { ACTION_VERBS } from './actionVerbs.js';
import { VAR_SCOPE_WORDS, isVarKeyword } from './vars.js';
import { DELEGATION_VERBS, ASYNC_MARK } from './delegation.js';
import { EXPORT_MODIFIER } from './blockTypes.js';
import { FREE_ROLE, freeLineRoles, marginOf } from './regions.js';

/**
 * `FOR <glob>, …` — the files a DIMENSION covers, from the project root. A
 * DOMAIN says its files with WRITES and READS (DOMAIN_LINES).
 */
export const GLOBS_LINE = 'FOR';

/**
 * A DIMENSION's own lines — FOR the files it covers, EACH what to translate
 * inside a file, STORE the store whose fields its records have. The one
 * spelling of them: the vocabulary, the block's contract and the lint's
 * placement check read it here.
 */
export const DIMENSION_LINES = [GLOBS_LINE, 'EACH', 'STORE'] as const;

/**
 * A DOMAIN's lines: `WRITES [<formula>] [IN <glob>, …]` the files work within
 * it may write, `READS …` the ones it may only read (src/domains.ts). A
 * formula's judgement takes `!`s, as IF's: `WRITES! <formula>`, `READS!!`.
 */
export const DOMAIN_LINES = ['WRITES', 'READS'] as const;
export type DomainLine = typeof DOMAIN_LINES[number];
export type DimensionLine = typeof DIMENSION_LINES[number];

/**
 * Static (non-force-level) keywords. Force-level families and their aliases
 * are loaded from src/config/force-levels.json at runtime via forceLevelConfig.
 */
const STATIC_KEYWORDS = [
  'PROCEDURE', 'TEMPLATE', 'EXTENDS', 'APPLIES',
  'IMPORT',
  'UNTIL', 'ABOUT',
  // OWNS is gone (WRITES/READS name DOMAINs), and WITH became the decorator `@WITH`
  // (src/decorators.ts): still lexed, so the lint names the rewrite.
  'ELSE', 'WHEN', 'OWNS', 'WITH',
  'RUN', 'VAR', 'IF',
  ...ACTION_VERBS,
  // FORK hands work to a copy of whoever runs it, WAIT takes back what a `~` started, MARK binds
  // zones to contracts (src/delegation.ts). A step's CONTEXT became its DELEGATE's form,
  // STRATEGY, LEAD and CONTRACT MARK + DELEGATE, PARALLEL `~` + WAIT or EACH: still lexed, so the lint names the rewrite.
  'FORK', 'WAIT', 'MARK', 'CONTRACT',
  // A variable's scope, right before VAR (`SESSION VAR plan`) — vars.ts parses it.
  ...VAR_SCOPE_WORDS,
  'ROLE', 'EXPERTISE', 'MANDATE', 'BUDGET', 'LENS-OUT', 'LENS-IN',
  'FLOW', 'STEP', 'PARALLEL', 'CONTEXT', 'BY',
  // TEAM body: MEMBER names the agents of the team (`MEMBER a, b`; lines add up).
  // DOMAINS, STRATEGY, LEAD, and a CONTRACT's DOMAIN and WITHIN lines are gone:
  // still lexed, so the lint names the rewrite.
  'MEMBER', 'STRATEGY', 'LEAD', 'DOMAINS', 'DOMAIN',
  // MAIN body (the block itself is a BLOCK_TYPES key): VERSION, and TEAMS — its teams — beside MEMBER, its standalone agents.
  'VERSION', 'TEAMS',
  'WITHIN',
  // STORE body: DRIVER names what keeps it (src/storeDrivers/), LASTS its
  // lifetime, KEY the field that identifies a record (so re-ingesting the same
  // thing updates it instead of duplicating). The record shape itself reuses
  // the template SLOTS grammar — no second type language. TYPE became DRIVER:
  // still lexed, so the lint names the rewrite.
  'STORE', 'DRIVER', 'TYPE', 'LASTS', 'KEY',
  // DIMENSION body: FOR the files it covers (globs from the project root), EACH
  // what to translate inside a file, STORE (already above) the fields of its records.
  'DIMENSION', GLOBS_LINE, 'EACH',
  ...DOMAIN_LINES,
  // `IN <store>:` — a block grouping the steps that work in one store. A
  // control-flow head, not a named declaration: it lives inside a runnable.
  'IN',
] as const;

type StaticKeyword = typeof STATIC_KEYWORDS[number];

/**
 * Keyword type: covers static keywords (with IDE autocomplete) plus open-ended
 * runtime-derived parametric force-level forms (e.g. `!MUST`, `MUST!!`).
 */
export type Keyword = StaticKeyword | (string & {});

const FORCE_LEVEL_BASES = getFamilyBases();
const ALIAS_NAMES = getAliasNames();
const LIFECYCLE_ALIASES = getLifecycleAliases();

/**
 * Full keyword list: static keywords + force-level family bases + alias names
 * + lifecycle aliases. Force-level parametric forms (MUST!, !MUST, MUST!!) are
 * matched by the regex pattern rather than enumerated here.
 */
export const KEYWORDS: string[] = [
  ...STATIC_KEYWORDS,
  ...FORCE_LEVEL_BASES,
  ...ALIAS_NAMES,
  ...LIFECYCLE_ALIASES,
];

/**
 * The line keywords a plugin's block takes (src/plugins.ts): learned when the
 * plugin is installed, lexed like the static ones — `ITEM the tests pass`.
 */
const PLUGIN_LINE_KEYWORDS = new Set<string>();
const PLUGIN_LINE_RE = /^([ \t]*)([A-Z][A-Z0-9-]*)[ \t]+(.+?)[ \t]*$/;

/** Teach the lexer a plugin's line keywords. */
export function addPluginLineKeywords(words: readonly string[]): void {
  for (const word of words) PLUGIN_LINE_KEYWORDS.add(word);
}

/** Escape a string for safe inclusion as a literal inside a RegExp source. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Build the keyword alternation regex.
// The keyword capture group (group 2) captures the full keyword string including
// any `!` prefix (negation) or `!` suffix(es) (amplification).
//
// Order of alternatives (longest match wins by construction):
//   1. !+ PREFIX forms: !MUST, !ALWAYS, etc.
//   2. BASE + !* SUFFIX forms: MUST, MUST!, MUST!! (greedy suffix)
//   3. Alias names: MUST-NOT, NON-NEGOTIABLE, NEVER
//   4. Static keywords: PROCEDURE, IMPORT, etc.
//
// This ensures `MUST!!` beats `MUST!` beats `MUST` via greedy `!*`.

const FORCE_BASES_ALT = FORCE_LEVEL_BASES.map(escapeRegex).join('|');

/** The trigger heads that take a `!` level, never a star: `WHEN` (`WHEN!` sugar for `WHEN` + `IF!`). */
export const TRIGGER_KINDS = ['WHEN'] as const;
export type TriggerKind = typeof TRIGGER_KINDS[number];
/** The trigger every alias is stored as once compiled (`ON-INVOKE` → `WHEN`). */
export const BASE_TRIGGER: TriggerKind = TRIGGER_KINDS[0];

/** Whether a word is a trigger head (`WHEN`) — without its `!`s. */
export function isTriggerKind(word: string): word is TriggerKind {
  return (TRIGGER_KINDS as readonly string[]).includes(word);
}

// Condition heads with a level: IF / IF! / IF!! (UNTIL alike). The `!`s say how
// little the agent is trusted with the condition — 0 it judges alone, 1 it sees
// the condition and a judge decides, 2 the condition is sealed (src/check.ts).
// `!IF` is lexed only so the vocabulary check rejects it by name. The heads and
// their highest level are check.ts's.
// A head may also carry its executor's stars (`IF*` a delegate, `IF**` a program decides),
// before or after the `!`s — a star with a `!` is the vocabulary check's error.
// `WHEN!` is sugar: the desugar pass rewrites it as `WHEN <condition>:` with
// `IF! <condition>:` beneath (src/desugar.ts). `WHEN!!` and `!WHEN` are lexed
// with their level only so the vocabulary check rejects them by name; no star.
const CONTROL_ALT = `!?(?:${CHECK_KINDS.join('|')})(?:!{1,${MAX_CHECK_LEVEL}}\\*{1,2}|\\*{1,2}!{0,${MAX_CHECK_LEVEL}}|!{0,${MAX_CHECK_LEVEL}})|!?(?:${TRIGGER_KINDS.join('|')})!{0,${MAX_CHECK_LEVEL}}`;

/** The heads that take a `!` level: the checked kinds and the triggers. */
export type ControlKind = CheckKind | TriggerKind;
const CONTROL_KINDS: readonly string[] = [...CHECK_KINDS, ...TRIGGER_KINDS];

/**
 * `IF!!` → `{ keyword: 'IF', level: 2 }`; `!IF` → level -1; `IF**` → executor 2;
 * `WHEN!` → `{ keyword: 'WHEN', level: 1 }`; any other word → null.
 */
export function splitControl(keyword: string): { keyword: ControlKind; level: number; executor?: number } | null {
  const stars = keyword.match(/\*+/)?.[0].length ?? 0;
  const split = splitBangs(keyword.replace(/\*+/, ''));
  if (!split || !CONTROL_KINDS.includes(split.base)) return null;
  if (split.level < -1 || split.level > MAX_CHECK_LEVEL || stars > 2) return null;
  if (isTriggerKind(split.base) && stars) return null;
  return { keyword: split.base as ControlKind, level: split.level, ...(stars ? { executor: stars } : {}) };
}
const ALIAS_ALT = ALIAS_NAMES.map(escapeRegex).join('|');
const STATIC_ALT = [...STATIC_KEYWORDS].map(escapeRegex).join('|');
const LIFECYCLE_ALT = LIFECYCLE_ALIASES.map(escapeRegex).join('|');

// Keyword group: one of:
//   - !+ followed by a base (prefix/negation form)
//   - base followed by !* (base or amplification form, greedy — picks up MUST!!)
//   - alias name
//   - lifecycle alias (ON-AGENT-PROMPTED, ON-INVOKE, …)
//   - static keyword
// A DOMAIN line with the `!`s of its formula's judgement: `WRITES!`, `READS!!` (splitDomainLine).
const DOMAIN_LINE_ALT = `(?:${DOMAIN_LINES.join('|')})!{1,2}`;

/** `WRITES!!` → `{ keyword: 'WRITES', level: 2 }`; any other word → null. */
export function splitDomainLine(keyword: string): { keyword: DomainLine; level: number } | null {
  const match = /^(WRITES|READS)(!{0,2})$/.exec(keyword);
  return match ? { keyword: match[1] as DomainLine, level: match[2].length } : null;
}

// A delegation verb with the mark that starts it without waiting: `DELEGATE~`, `FORK~` (src/delegation.ts).
const ASYNC_ALT = `(?:${DELEGATION_VERBS.join('|')})${escapeRegex(ASYNC_MARK)}`;

const KW_GROUP = `(?:${CONTROL_ALT}|${DOMAIN_LINE_ALT}|${ASYNC_ALT}|PROCEDURE\\*{1,2}|!+(?:${FORCE_BASES_ALT})|(?:${FORCE_BASES_ALT})!*|${ALIAS_ALT}|${LIFECYCLE_ALT}|${STATIC_ALT})`;

const KEYWORD_WITH_REST_RE = new RegExp(`^([ \\t]*)(${KW_GROUP})[ \\t]+(.+?)[ \\t]*$`);
// Keywords that stand alone on a line: IF, ELSE, PARALLEL and the DISTILL levels —
// still lexed bare, so the lint names what each lacks (a bare ELSE: its colon).
const KEYWORD_BARE_RE = /^([ \t]*)(IF|ELSE|PARALLEL|!?DISTILL!{0,2})[ \t]*$/;
// `ELSE:` — the else head, its block colon carried in its rest as a bare lifecycle hook's is.
const ELSE_HEAD_RE = /^([ \t]*)(ELSE)[ \t]*(?<colon>:)[ \t]*$/;
/** What a free block's closer carries beside its content's fields (src/regions.ts). */
const CLOSER_MARK = { closes: true } as const;

// Lifecycle hook opener: `ON-X` or `ON-X:` (bare keyword, optional block colon).
// The optional trailing colon is captured into the keyword's rest so a colon
// form desugars into a `WHEN <phase>:` block opener — byte-identical to a
// hand-written WHEN block — while the bare form stays a prose WHEN line. The
// legacy `ON-INVOKE <text>` form is handled by KEYWORD_WITH_REST_RE above.
const LIFECYCLE_BARE_RE = new RegExp(`^([ \\t]*)(${LIFECYCLE_ALT})([ \\t]*:)?[ \\t]*$`);
const PROC_REF_RE = /^([ \t]*)(@[a-zA-Z0-9][\w-]*)\b[ \t]*(.*?)[ \t]*$/;
// A block decorator: the mark, an uppercase key, its items, a colon when it opens a block (src/decorators.ts).
const DECORATOR_RE = /^([ \t]*)@([A-Z][A-Z0-9-]*)(?:[ \t]+(.*?))?[ \t]*(:)?[ \t]*$/;

/**
 * Block-opener line: `<KEY>[ <rest>]:` at any indent.
 *
 * KEY is any uppercase identifier — the lexer does NOT validate against a
 * primitive whitelist. The downstream parser (parseBlocks) looks up KEY in
 * the BlockType registry; unknown keys produce a parser-level diagnostic,
 * not a lex error. This keeps the lexer kind-agnostic and lets new
 * primitives be added by registering them, with zero lexer change.
 *
 * `rest` is the text between KEY and the trailing `:` (may contain spaces),
 * carrying the block's name (e.g. `PROCEDURE foo:`), trigger phrase
 * (`WHEN something happens:`), or be empty (`PARALLEL:`).
 */
const BLOCK_OPENER_RE = /^([ \t]*)([A-Z][A-Z0-9_-]*)(?:[ \t]+(.*?))?[ \t]*:[ \t]*$/;

/**
 * An exported declaration: `EXPORT` before a word that opens a VAR line
 * (`VAR`, a scope word) — one line, never a block opener, even when it ends
 * with `:`. Its grammar is vars.ts's (parseExportedVar), never re-encoded here.
 */
const EXPORT_LINE_RE = new RegExp(`^([ \\t]*)(${EXPORT_MODIFIER})[ \\t]+((\\S+).*?)[ \\t]*$`);

export interface Position {
  /** 1-based line number in the source. */
  line: number;
  /** 1-based column of the first non-space character (1 for blank lines). */
  col: number;
  /** Number of leading space characters (tabs counted as 1). */
  indent: number;
}

export type Token =
  | (Position & { kind: 'blank' })
  | (Position & { kind: 'comment'; raw: string })
  // `level`: the level of an IF/UNTIL head (`IF!` 1, `IF!!` 2, `!IF` -1 — splitControl) or of a DOMAIN line (`WRITES!` 1 — splitDomainLine); absent = 0.
  // `executor`: the stars of an IF/UNTIL head (`IF*` 1 a delegate, `IF**` 2 a program); absent = the agent.
  // `async`: a delegation verb marked `~` (`DELEGATE~`) — it starts the work and goes on (src/delegation.ts).
  | (Position & { kind: 'keyword'; keyword: Keyword; rest: string; raw: string; level?: number; executor?: number; async?: true })
  | (Position & { kind: 'blockOpener'; key: string; rest: string; raw: string })
  | (Position & { kind: 'procRef'; name: string; trailing: string; raw: string })
  // `@KEY items` above a block, `@KEY items:` opening one — a block decorator (src/decorators.ts).
  | (Position & { kind: 'decorator'; key: string; rest: string; opens: boolean; raw: string })
  | (Position & { kind: 'unknown'; raw: string })
  // A line of a free block (`BODY:` … `:BODY`, src/regions.ts) — `head` its head's key, `closes` on the closer.
  // Read by no one: its `indent` is its head's plus one whatever it is written at, so every
  // pass that nests lines by indentation keeps it beneath its head; `raw` is the line as written.
  | (Position & { kind: 'free'; raw: string; head: string; closes?: true });

/** `PROCEDURE**` → its word and stars; any other keyword → null. */
function procedureMark(keyword: string): { word: string; executor: number } | null {
  const mark = splitExecutorMark(keyword);
  return mark.executor && mark.word === 'PROCEDURE' ? mark : null;
}

/**
 * Raw lexer — emits tokens as written in the source, with no alias resolution.
 * Prefer `lex()` in application code; reach for `lexRaw()` only where the
 * tokens must be read before desugaring — tests inspecting pre-desugar shapes.
 */
export function lexRaw(source: string): Token[] {
  const out: Token[] = [];
  const lines = source.split(/\r?\n/);
  const roles = freeLineRoles(lines);
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const line = index + 1;
    const role = roles[index];

    // A free block's content and closer are read by no one.
    if (role.role === FREE_ROLE.content || role.role === FREE_ROLE.closer) {
      out.push({ kind: 'free', line, col: marginOf(raw) + 1, indent: role.headIndent + 1, raw, head: role.key, ...(role.role === FREE_ROLE.closer ? CLOSER_MARK : {}) });
      continue;
    }

    if (raw.trim() === '') {
      out.push({ kind: 'blank', line, col: 1, indent: 0 });
      continue;
    }

    const indent = marginOf(raw);
    const col = indent + 1;

    // Lines starting with `#` are comments — ignored by the compiler and not
    // emitted to the bundled .md output.
    if (raw.startsWith('#')) {
      out.push({ kind: 'comment', line, col: 1, indent: 0, raw });
      continue;
    }

    // `EXPORT VAR …` is a declaration, before any block opener: its `:` never opens one.
    const exportVar = raw.match(EXPORT_LINE_RE);
    if (exportVar && isVarKeyword(exportVar[4])) {
      out.push({ kind: 'keyword', line, col, indent, keyword: exportVar[2], rest: exportVar[3], raw });
      continue;
    }

    // Block-opener: `<NEW-KEY>[ <rest>]:` for primitives that are NOT in the
    // existing keyword whitelist (POLICY, SKILL,
    // AGENT, TOOL …). Known keywords keep their legacy emission to
    // preserve every downstream lint/render consumer. The universal parser
    // (parseBlocks) recognises both forms via a normalising helper, so the
    // grammar `<KEY> <name>: <block>` works regardless of whether KEY is a
    // legacy keyword or a new one — but the *token stream* changes only for
    // keys that didn't exist before.
    const bo = raw.match(BLOCK_OPENER_RE);
    if (bo && !KEYWORDS.includes(bo[2])) {
      out.push({
        kind: 'blockOpener', line, col, indent,
        key: bo[2],
        rest: (bo[3] ?? '').trim(),
        raw,
      });
      continue;
    }

    const kw = raw.match(KEYWORD_WITH_REST_RE);
    if (kw) {
      // A PROCEDURE head may carry its executor's stars (`PROCEDURE** name:`) — src/executor.ts.
      const mark = procedureMark(kw[2]);
      const control: { keyword: string; level: number; executor?: number } | null = mark ? null : splitControl(kw[2]) ?? splitDomainLine(kw[2]);
      const async = kw[2].endsWith(ASYNC_MARK);
      out.push({
        kind: 'keyword', line, col, indent,
        keyword: (mark?.word ?? control?.keyword ?? (async ? kw[2].slice(0, -ASYNC_MARK.length) : kw[2])) as Keyword,
        ...(async ? { async: true as const } : {}),
        ...(mark ? { executor: mark.executor } : {}),
        rest: kw[3],
        raw,
        ...(control?.level ? { level: control.level } : {}),
        ...(control?.executor ? { executor: control.executor } : {}),
      });
      continue;
    }

    const pluginLine = raw.match(PLUGIN_LINE_RE);
    if (pluginLine && PLUGIN_LINE_KEYWORDS.has(pluginLine[2])) {
      out.push({ kind: 'keyword', line, col, indent, keyword: pluginLine[2] as Keyword, rest: pluginLine[3], raw });
      continue;
    }

    const lifecycle = raw.match(LIFECYCLE_BARE_RE);
    if (lifecycle) {
      out.push({
        kind: 'keyword', line, col, indent,
        keyword: lifecycle[2] as Keyword,
        rest: lifecycle[3] ? ':' : '',   // carry the block colon, if written
        raw,
      });
      continue;
    }

    const bare = raw.match(KEYWORD_BARE_RE) ?? raw.match(ELSE_HEAD_RE);
    if (bare) {
      out.push({
        kind: 'keyword', line, col, indent,
        keyword: bare[2] as Keyword,
        rest: bare.groups?.colon ?? '',   // the block colon of `ELSE:`
        raw,
      });
      continue;
    }

    const decorator = raw.match(DECORATOR_RE);
    if (decorator) {
      out.push({ kind: 'decorator', line, col, indent, key: decorator[2], rest: (decorator[3] ?? '').trim(), opens: decorator[4] === ':', raw });
      continue;
    }

    const proc = raw.match(PROC_REF_RE);
    if (proc) {
      out.push({
        kind: 'procRef', line, col, indent,
        name: proc[2].slice(1),
        trailing: proc[3] ?? '',
        raw,
      });
      continue;
    }

    out.push({ kind: 'unknown', line, col, indent, raw });
  }
  return out;
}

/**
 * Lex a `.ap` source string and apply the desugar (alias resolution) pass.
 * This is the standard entry point for all application code.
 */
export function lex(source: string): Token[] {
  return desugar(lexRaw(source));
}

/** A keyword line written as a block head — its rest ends with the block colon (`WHEN x:`, `WITH a:`). */
export function opensBlock(token: Token | undefined): boolean {
  return token?.kind === 'keyword' && token.rest.trimEnd().endsWith(':');
}
