// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The judge lock (`agent-pack.judge.lock`, project root, meant for git): the
 * decisions a build depends on and no machine takes — which judge, its pinned
 * model, and the verdicts a human wrote.
 *
 *   { "version": 1, "judge": "jev", "model": "<pinned>",
 *     "decisions": { "<key>": { "p": 1, "by": "human" } } }
 *
 * A key is a short hash of the check (id + statement) and the line text — the
 * file never reveals either, and editing the rule or the line invalidates it.
 * The judge writes the lock only to pin the model from its first answer; after
 * that only humans edit it. A decision wins over any machine verdict.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { JudgeCheck, JudgeQuestion } from './types.js';
import { sha256Hex } from '../apdoc/ids.js';
import { JSON_INDENT } from '../services/fs.js';

/** A human decision: a probability on one check of one line text. */
export interface Decision {
  p: number;
  by?: 'human';
}

interface LockData {
  version: 1;
  judge: string;
  model: string | null;
  decisions: Record<string, Decision>;
}

/**
 * The key of one check on what the judge reads of a line (`judgeState`: the line
 * text itself for most rules) — with the check's YES/NO criteria when it has any.
 */
export function verdictKey(check: JudgeCheck, state: string): string {
  const criteria = check.criteria ? `${JSON.stringify(check.criteria)}\n` : '';
  return sha256Hex(`${check.id}\n${check.statement}\n${criteria}${state}`).slice(0, 16);
}

/** The key of a question asked as is on a state — a domain formula's on one file (src/domains.ts). */
export function questionKey(question: JudgeQuestion, state: string): string {
  return sha256Hex(`${question.id}\n${question.question}\n${state}`).slice(0, 16);
}

/** Whether `p` is a probability. */
export function isProbability(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

export class JudgeLock {
  /** A decision was added in this run: the lock is written at the end. */
  private dirty = false;

  private constructor(private readonly path: string, private readonly data: LockData, private readonly pinnedOnLoad: boolean) {}

  /** Read the lock — no model and no decision when it does not exist yet. */
  static load(path: string, judge: string): JudgeLock {
    if (!existsSync(path)) return new JudgeLock(path, { version: 1, judge, model: null, decisions: {} }, false);
    let data: LockData;
    try {
      data = JSON.parse(readFileSync(path, 'utf-8'));
    } catch (err) {
      throw new Error(`Invalid JSON in the judge lock ${path}: ${(err as Error).message}`);
    }
    if (data?.version !== 1 || typeof data.decisions !== 'object' || data.decisions === null) {
      throw new Error(`The judge lock ${path} is not a version 1 judge lock`);
    }
    for (const [key, entry] of Object.entries(data.decisions)) {
      const decision = entry as { p?: unknown; choice?: unknown } | null;
      // A file's domain the developer once chose: domains are DOMAIN blocks now — dropped at the next write.
      if (typeof decision?.choice === 'string' && decision.p === undefined) { delete data.decisions[key]; continue; }
      if (!isProbability(decision?.p)) throw new Error(`The judge lock ${path}: the decision "${key}" has no p between 0 and 1`);
    }
    // Another judge's pinned model is not this judge's: it is pinned again.
    const model = data.judge === judge && typeof data.model === 'string' ? data.model : null;
    return new JudgeLock(path, { version: 1, judge, model, decisions: data.decisions }, model !== null);
  }

  /** The pinned model, or null until the first answer. */
  get model(): string | null {
    return this.data.model;
  }

  get judge(): string {
    return this.data.judge;
  }

  /** Every decision, read-only. */
  get decisions(): Readonly<Record<string, Decision>> {
    return this.data.decisions;
  }

  /** Pin the model, once. */
  pin(model: string): void {
    this.data.model ??= model;
  }

  /** The human decision for a key, or null. */
  decision(key: string): Decision | null {
    return this.data.decisions[key] ?? null;
  }

  /** Write the lock when this run pinned its model, or took a decision for the developer — the only writes the judge ever makes to it. */
  save(): void {
    if (!this.dirty && (this.pinnedOnLoad || this.data.model === null)) return;
    const keys = Object.keys(this.data.decisions).sort();
    const out = {
      version: 1,
      judge: this.data.judge,
      model: this.data.model,
      decisions: Object.fromEntries(keys.map(key => [key, this.data.decisions[key]])),
    };
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, `${JSON.stringify(out, null, JSON_INDENT)}\n`, 'utf-8');
  }
}
