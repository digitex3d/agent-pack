// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * Token-level alias resolution (desugar pass).
 *
 * Maps source-level syntactic aliases to their canonical keyword equivalents
 * so that all downstream consumers (parser, linter, bundler) see only the
 * canonical form. The alias table has two layers:
 *
 *   - STATIC_ALIASES: lifecycle hooks from `lifecycles.json` (e.g. ON-INVOKE →
 *     WHEN with rest override "this agent is called", ON-AGENT-PROMPTED → WHEN
 *     "the agent receives a new user prompt"). The source block colon is
 *     re-appended so `ON-X:` becomes a `WHEN <phase>:` block opener.
 *   - FORCE_LEVEL_ALIASES: derived at module load from `force-levels.json`
 *     (e.g. NON-NEGOTIABLE → MUST!!, NEVER → !ALWAYS, MUST-NOT → !MUST).
 *
 * Design notes:
 * - Pure function: does not mutate its input, always returns a new array.
 * - Non-alias tokens pass through by reference (no allocation).
 * - `raw`, `line`, `col`, and `indent` are preserved from the source token so
 *   error messages point to the original source line, not the expansion.
 * - When a rule defines `rest`, it overrides the source rest. Otherwise the
 *   source rest is preserved.
 *
 * Circular-dependency note:
 * This module uses `import type` from `lexer.ts` exclusively. TypeScript erases
 * type-only imports, so the compiled `desugar.js` contains no runtime import
 * from `lexer.js`. The runtime graph is one-directional: lexer.js → desugar.js.
 */

import type { Token, Keyword } from './lexer.js';
import { getAliasNames, aliasToCanonical } from './forceLevelConfig.js';
import { isBlank, isKeyword, isSilent } from './tokenKinds.js';
import { getLifecycleAliases, lifecycleToWhen } from './lifecycleConfig.js';

export interface AliasRule {
  from: string;
  to: { keyword: string; rest?: string };
}

/**
 * Static aliases: lifecycle hooks (`ON-INVOKE`, `ON-AGENT-PROMPTED`, …) built
 * from `lifecycles.json`. Each maps to a canonical module-level WHEN whose rest
 * is the phase text, so it behaves exactly like a WHEN.
 *
 * The trailing block colon is NOT part of the static rest: the lexer emits a
 * lifecycle keyword with `rest === ':'` when the source wrote `ON-X:`, and
 * `desugar` re-appends that colon so `ON-X:` expands to `WHEN <phase>:`
 * (a block opener) while bare `ON-X` expands to `WHEN <phase>` (a prose line).
 */
export const STATIC_ALIASES: AliasRule[] = getLifecycleAliases().map(name => ({
  from: name,
  to: { keyword: 'WHEN', rest: lifecycleToWhen(name) as string },
}));

/** Force-level aliases built from `force-levels.json` at module load. */
export const FORCE_LEVEL_ALIASES: AliasRule[] = getAliasNames().map(name => ({
  from: name,
  to: { keyword: aliasToCanonical(name) },   // rest NOT overridden — preserved from source
}));

const ALL_ALIASES = new Map<string, AliasRule['to']>(
  [...STATIC_ALIASES, ...FORCE_LEVEL_ALIASES].map(rule => [rule.from, rule.to]),
);

/**
 * Resolve all alias keywords in `tokens` to their canonical equivalents.
 *
 * Only `keyword` tokens are inspected; all other token kinds pass through
 * unchanged. For matched aliases, a new token object is returned that carries
 * the canonical `keyword` (and the rule's `rest` when provided) while
 * preserving `kind`, `raw`, `line`, `col`, and `indent` from the source token.
 */
export function desugar(tokens: Token[]): Token[] {
  return elseIfChains(checkedTriggers(tokens)).map(token => {
    if (token.kind !== 'keyword') return token;
    const target = ALL_ALIASES.get(token.keyword as string);
    if (!target) return token;
    // When the alias overrides the rest (lifecycle hooks), re-append the block
    // colon the lexer carried in the source rest, so `ON-X:` → `WHEN <phase>:`
    // (block opener) and bare `ON-X` → `WHEN <phase>` (prose line).
    const rest = target.rest === undefined
      ? token.rest                                                 // preserve source rest
      : target.rest + (token.rest.trimEnd().endsWith(':') ? ':' : '');
    return {
      ...token,
      keyword: target.keyword as Keyword,
      rest,
    };
  });
}

/**
 * `WHEN! <condition>:` is sugar for a prose trigger with a checked branch beneath:
 *
 *   WHEN! {{request}} submits one idea:      WHEN {{request}} submits one idea:
 *       RUN shape-idea                 →         IF! {{request}} submits one idea:
 *                                                    RUN shape-idea
 *
 * The agent still picks the moment, as for every WHEN; the judge decides the
 * condition, as for every IF!, and everything downstream sees only that pair.
 * The IF! head takes the body's indent and the body moves one level deeper —
 * the level being the body's own, so the rewrite is byte-identical to the
 * hand-written form. Every rewritten token's `raw` is its rewritten line: the
 * pipeline rebuilds a block's body from `raw` and lexes it again, so the pass
 * must be idempotent — a re-lex of its output finds nothing left to rewrite.
 * Both heads keep the source line. `WHEN!!` (level 2) and `!WHEN` (level -1)
 * are left as they are: the vocabulary check rejects them — a sealed
 * condition could not sit in a prose head.
 */
function checkedTriggers(tokens: Token[]): Token[] {
  const isSugar = (token: Token): token is Token & { kind: 'keyword' } => token.kind === 'keyword' && token.keyword === 'WHEN' && token.level === 1;
  if (!tokens.some(isSugar)) return tokens;
  const out: Token[] = [];
  const shifts: { above: number; by: number }[] = [];   // open rewrites: a line deeper than `above` moves by `by`
  tokens.forEach((token, index) => {
    if (token.kind !== 'blank') while (shifts.length && token.indent <= shifts[shifts.length - 1].above) shifts.pop();
    const by = shifts.reduce((total, shift) => total + shift.by, 0);
    if (!isSugar(token)) { out.push(moved(token, by)); return; }
    const step = bodyStep(tokens, index);
    const { level: _level, ...plain } = token;
    const line = (keyword: string, indent: number) => `${' '.repeat(indent)}${keyword} ${token.rest}`;
    out.push({ ...plain, indent: token.indent + by, raw: line('WHEN', token.indent + by) });
    out.push({ ...plain, keyword: 'IF' as Keyword, level: 1, indent: token.indent + by + step, raw: line('IF!', token.indent + by + step) });
    shifts.push({ above: token.indent, by: step });
  });
  return out;
}

/** The indent a rewritten head's body moves by: the body's own step, or the default one when it has none. */
const DEFAULT_STEP = 4;

/** A token moved `by` columns deeper, its `raw` with it — a blank line has no indent to move. */
function moved<T extends Token>(token: T, by: number): T {
  return by && !isBlank(token) && 'raw' in token ? { ...token, indent: token.indent + by, raw: ' '.repeat(by) + token.raw } : token;
}

/** How much deeper than the head at `index` its body sits. */
function bodyStep(tokens: Token[], index: number): number {
  const body = tokens.slice(index + 1).find(following => !isBlank(following));
  return body && body.indent > tokens[index].indent ? body.indent - tokens[index].indent : DEFAULT_STEP;
}

/** `ELSE IF <condition>:` as written — a plain IF only: a malformed head is left for the lint to name. */
const ELSE_IF_RE = /^IF[ \t]+(\S.*:)[ \t]*$/;

/**
 * `ELSE IF <condition>:` is sugar for an ELSE holding an IF:
 *
 *   IF a:            IF a:
 *       DO one           DO one
 *   ELSE IF b:   →   ELSE:
 *       DO two           IF b:
 *   ELSE:                    DO two
 *       DO three         ELSE:
 *                            DO three
 *
 * The IF takes the body's indent and the body moves one level deeper; the ELSE
 * or ELSE IF that continues the chain moves with it — it is the inner IF's — so
 * a chain of ELSE IFs nests one level per link. Lines outside the chain keep
 * their place. Both heads keep the source line, and every rewritten `raw` is its
 * rewritten line, so a re-lex finds nothing left to rewrite (see checkedTriggers).
 */
function elseIfChains(tokens: Token[]): Token[] {
  const isSugar = (token: Token): token is Token & { kind: 'keyword' } => isKeyword(token, 'ELSE') && ELSE_IF_RE.test(token.rest.trim());
  if (!tokens.some(isSugar)) return tokens;
  const out: Token[] = [];
  const shifts: { above: number; by: number }[] = [];   // open rewrites: a line deeper than `above` moves by `by`; an ELSE at `above` continues the chain
  tokens.forEach((token, index) => {
    const continues = isKeyword(token, 'ELSE');
    if (!isSilent(token)) {
      while (shifts.length && (token.indent < shifts[shifts.length - 1].above || (token.indent === shifts[shifts.length - 1].above && !continues))) shifts.pop();
    }
    const by = shifts.reduce((total, shift) => total + shift.by, 0);
    if (!isSugar(token)) { out.push(moved(token, by)); return; }
    const step = bodyStep(tokens, index);
    const indent = token.indent + by;
    out.push({ ...token, rest: ':', indent, raw: `${' '.repeat(indent)}ELSE:` });
    out.push({ ...token, keyword: 'IF' as Keyword, rest: token.rest.trim().slice('IF'.length).trim(), indent: indent + step, raw: `${' '.repeat(indent + step)}${token.rest.trim()}` });
    shifts.push({ above: token.indent, by: step });
  });
  return out;
}
