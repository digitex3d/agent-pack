// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The `.apx` files `bundle all` writes — one per agent, whatever adapters are
 * configured: the apx is agent-pack's standard output. Adapters only choose
 * what goes into their harness: a pointer to the apx, or the complete `.md`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PACKAGE_ROOT, JUDGE_LOCK_DEFAULT, packageVersion, type Config } from '../config.js';
import type { EmittedFile } from '../../adapters/types.js';
import { apxFile, payloadFor, storeSections, unitApxFile, type ApxLimits, type ApxPayload, type Held, type UnitSection } from './payload.js';
import { unitHolds } from './unit.js';
import type { ApxChecks } from './engine.js';
import { JudgeLock } from '../judge/lock.js';
import { FORMULAS, fill } from '../formulas.js';

import { APX_DIR, apxPath } from './paths.js';

let engine: string | null = null;

/**
 * The agent's `.apx` (engine + data), and the `package.json` that makes Node
 * run every `.apx` in the directory as CommonJS — even inside a project whose
 * own package.json says `"type": "module"`.
 */
export function apxFiles(agent: string, document: string, projectRoot: string, compress: boolean, checks: ApxChecks | null = null, limits: ApxLimits = {}): EmittedFile[] {
  engine ??= readFileSync(resolve(PACKAGE_ROOT, 'dist/apx-engine.js'), 'utf-8');
  return [
    { path: resolve(projectRoot, apxPath(agent)), content: apxFile(engine, apxPayload(document, checks, limits), compress, agent) },
    { path: resolve(projectRoot, APX_DIR, 'package.json'), content: '{ "type": "commonjs" }\n' },
  ];
}

/**
 * A unit's `.apx`, `.agent-pack/apx/<unit>.apx` — the main's or a team's: the
 * engine once, the unit's section, and the store: its own document (the
 * document of its flows) and the document of everything it holds, taken from
 * `documents` — the documents this build compiled, by name — every block
 * once. A unit holding what the build has no document for — what failed to
 * build — fails, and its apx is left as it was.
 */
export function unitApxFiles(unit: UnitSection, projectRoot: string, documents: ReadonlyMap<string, string>, config: Config): EmittedFile[] {
  engine ??= readFileSync(resolve(PACKAGE_ROOT, 'dist/apx-engine.js'), 'utf-8');
  const checks = apxChecks(config, projectRoot);
  const limits = apxLimits(config);
  const ownDocument = documents.get(unit.name);
  if (ownDocument === undefined) throw new Error(FORMULAS.messages.unit.ownFailed);
  const own: Held = { name: '', payload: apxPayload(ownDocument, checks, limits) };
  const heldNames = unitHolds(unit);
  const held: Held[] = heldNames.map(name => {
    const document = documents.get(name);
    if (document === undefined) throw new Error(fill(FORMULAS.messages.unit.heldFailed, { kind: unit.kind, unit: unit.name, name }));
    return { name, payload: apxPayload(document, checks, limits) };
  });
  return [{ path: resolve(projectRoot, apxPath(unit.name)), content: unitApxFile(engine, packageVersion(), unit, storeSections([own, ...held], config.bundle.apxCompress === true)) }];
}

/** The payload of a document an apx holds — an agent's, a unit's own or one it holds: the one way every apx's is made. */
function apxPayload(document: string, checks: ApxChecks | null = null, limits: ApxLimits = {}): ApxPayload {
  return payloadFor(document, { agentPackVersion: packageVersion(), checks, limits });
}

/** What every apx records of the config's limits: `wait.max`, `mark.max`, and the store drivers its engine imports again. */
export function apxLimits(config: Config): ApxLimits {
  return { waitMax: config.wait?.max ?? null, markMax: config.mark?.max ?? null, drivers: config.drivers ?? null };
}

/**
 * What every apx records of the `checks` config key — null without one. The
 * model is the one the judge lock pins for that same judge (the compile-time
 * judge's lock, `judge.lock`, or its default path): a project that pins its
 * judge's model checks conditions with it too; otherwise the judge's own
 * default answers, and every check records the model that did.
 */
export function apxChecks(config: Config, projectRoot: string): ApxChecks | null {
  const checks = config.checks;
  if (!checks) return null;
  const model = JudgeLock.load(config.judge?.lock ?? resolve(projectRoot, JUDGE_LOCK_DEFAULT), checks.adapter.name).model;
  return { adapter: checks.adapter.name, threshold: checks.threshold, ...(model ? { model } : {}) };
}
