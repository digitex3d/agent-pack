// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The one test file of the suite: every case under cases/<level>/ is run and
 * its output must match the case's expected.txt — a vitest file snapshot.
 * A missing expected.txt fails (update: 'none' in vitest.config.ts); the
 * developer writes or rewrites it with `npm run spec -- -u`, and reviews the diff.
 *
 * Every core case also checks that the .ap.json each adapter's bundle writes
 * is the core's document, but for the meta fields the bundle may add.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { builtinAdapters } from '../../dist/src/adapter-registry.js';
import { LEVELS, bundledDocuments, coreDocuments } from './levels.ts';

const CASES_DIR = join(import.meta.dirname, '..', 'cases');
const CASE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CASE_FIELDS = ['proves', 'source'] as const;
/**
 * The meta fields a bundle may write differently from the core's document — the
 * only ones. The active adapter's (src/apdoc/types.ts, ApDocumentMeta):
 * forceLevels and enums with its renderings, flowRun, phrases, sessionEnv; and
 * the bundle's own: dashboard, weighed over the whole project.
 */
const BUNDLE_META_FIELDS = ['forceLevels', 'enums', 'flowRun', 'phrases', 'sessionEnv', 'dashboard'];

function listFolders(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => statSync(join(dir, name)).isDirectory()).sort();
}

/** What a case proves, from its case.json — refused unless its name is kebab-case and `proves` and `source` are written. */
function readProves(level: string, name: string, dir: string): string {
  if (!CASE_NAME_RE.test(name)) throw new Error(`ERROR case name "${name}" is not kebab-case`);
  const info = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')) as Record<string, unknown>;
  for (const field of CASE_FIELDS) {
    const value = info[field];
    if (typeof value !== 'string' || value.trim() === '') throw new Error(`ERROR ${level}/${name}: case.json needs a non-empty "${field}"`);
  }
  return info.proves as string;
}

/** A document's JSON with the meta fields a bundle may change taken out. */
function withoutBundleMeta(json: string): unknown {
  const document = JSON.parse(json) as { meta: Record<string, unknown> };
  for (const field of BUNDLE_META_FIELDS) delete document.meta[field];
  return document;
}

test('every level folder is a known level', () => {
  expect(listFolders(CASES_DIR).filter(level => !(level in LEVELS)), 'ERROR unknown level under cases/').toEqual([]);
});

for (const [level, run] of Object.entries(LEVELS)) {
  const names = listFolders(join(CASES_DIR, level));
  // vitest fails an empty describe: a level with no case declares none.
  if (names.length === 0) continue;
  describe(level, () => {
    for (const name of names) {
      const dir = join(CASES_DIR, level, name);
      test(name, async () => {
        const proves = readProves(level, name, dir);
        await expect(await run(dir), `ERROR ${level}/${name} — ${proves}`).toMatchFileSnapshot(join(dir, 'expected.txt'));
      });
      if (level !== 'core') continue;
      for (const adapter of builtinAdapters().map(plugin => plugin.name)) {
        test(`${name} — the ${adapter} bundle writes the core's document`, async () => {
          const core = await coreDocuments(dir);
          const bundled = await bundledDocuments(dir, adapter, core.keys());
          for (const [document, json] of core) {
            expect(withoutBundleMeta(bundled.get(document) ?? ''), `ERROR ${document}.ap.json from ${adapter} differs from the core's document`).toEqual(withoutBundleMeta(json));
          }
        });
      }
    }
  });
}
