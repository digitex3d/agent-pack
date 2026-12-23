// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * What a lexed line is, asked of its token — the passes that walk lines (the
 * desugar pass, the lint, the document builder) ask here instead of comparing
 * kinds by hand. Type-only import of lexer.ts, as desugar.ts: the lexer imports
 * desugar.ts at runtime, so nothing here may import it back.
 */
import type { Token } from './lexer.js';

type KeywordToken = Extract<Token, { kind: 'keyword' }>;

/** The kinds of the lines that say nothing: a sibling scan steps over them. */
const SILENT_KINDS: ReadonlySet<Token['kind']> = new Set(['blank', 'comment']);
const BLANK_KIND: Token['kind'] = 'blank';
const KEYWORD_KIND: Token['kind'] = 'keyword';
const FREE_KIND: Token['kind'] = 'free';

/** A blank line or a comment. */
export function isSilent(token: Token): boolean {
  return SILENT_KINDS.has(token.kind);
}

/** A line of a free block — its content or its closer (src/regions.ts). */
export function isFree(token: Token): token is Extract<Token, { kind: 'free' }> {
  return token.kind === FREE_KIND;
}

/** A blank line. */
export function isBlank(token: Token): boolean {
  return token.kind === BLANK_KIND;
}

/** A keyword line — `ELSE:`, `IF a:` — and, when `keyword` is given, that keyword's. */
export function isKeyword(token: Token, keyword?: string): token is KeywordToken {
  return token.kind === KEYWORD_KIND && (keyword === undefined || (token as KeywordToken).keyword === keyword);
}
