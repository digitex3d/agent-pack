// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The levels of the suite: each one turns a case folder into the text its run
 * produced, compared with the case's expected.txt.
 *
 * `core`: project/ is compiled by the core with no adapter; the output is the
 * document (ApDocument, as its canonical JSON) of every agent, then of every
 * team and of the main. It runs the built package in dist/ — the core finds its
 * built-in library from there — which `npm run spec` rebuilds before every run.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from '../../dist/src/config.js';
import { discoverAgentsByWalk } from '../../dist/src/agentDiscovery.js';
import { bundleAgentObjectFromConfig } from '../../dist/src/compiler/index.js';
import { teamNamesUnder } from '../../dist/src/services/teamMetadata.js';
import { readMainFile } from '../../dist/src/services/mainMetadata.js';
import { ApDocument } from '../../dist/src/apdoc/document.js';

export type Level = (caseDir: string) => Promise<string>;

/** A project's documents, by the name of the agent, team or main each one is. */
export type Documents = Map<string, string>;

const CLI = resolve(import.meta.dirname, '..', '..', 'dist', 'index.js');
const COMPILED_DIR = join('.agent-pack', 'compiled');

/** Run `fn` on a fresh copy of the case's project, removed afterwards: the case folder is never written. */
async function inProjectCopy<T>(caseDir: string, fn: (project: string) => Promise<T> | T): Promise<T> {
  const project = mkdtempSync(join(tmpdir(), 'ap-spec-'));
  try {
    cpSync(join(caseDir, 'project'), project, { recursive: true });
    return await fn(project);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

/** The core's documents of the case's project, compiled with no adapter; each must read back from its JSON. */
export function coreDocuments(caseDir: string): Promise<Documents> {
  return inProjectCopy(caseDir, async project => {
    const cwd = process.cwd();
    // The core reads the project from the working directory, as the CLI does.
    process.chdir(project);
    try {
      const config = await loadConfig([]);
      const main = readMainFile(project)?.name;
      const names = [
        ...discoverAgentsByWalk(config).map(agent => agent.name),
        ...teamNamesUnder(config.teamsDir),
        ...(main ? [main] : []),
      ];
      const documents: Documents = new Map();
      for (const name of names) {
        const { structure } = await bundleAgentObjectFromConfig(name, config, { bundleConfig: config.bundle, vars: { name } });
        if (!structure) throw new Error(`ERROR ${name}: no document was compiled`);
        const json = structure.asJson();
        if (ApDocument.fromJson(json).asJson() !== json) throw new Error(`ERROR ${name}: the document does not read back from its JSON`);
        documents.set(name, json);
      }
      return documents;
    } finally {
      process.chdir(cwd);
    }
  });
}

/** The .ap.json files `agent-pack bundle all --adapter <adapter>` writes for the case's project. */
export function bundledDocuments(caseDir: string, adapter: string, names: Iterable<string>): Promise<Documents> {
  return inProjectCopy(caseDir, project => {
    // A HOME of its own: the developer's ~/.agent-pack never reaches a case.
    const run = spawnSync(process.execPath, [CLI, 'bundle', 'all', '--adapter', adapter, '--plain'], { cwd: project, env: { ...process.env, HOME: project }, encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`ERROR bundle --adapter ${adapter} failed:\n${run.stdout}${run.stderr}`);
    return new Map([...names].map(name => [name, readFileSync(join(project, COMPILED_DIR, `${name}.ap.json`), 'utf8')]));
  });
}

async function core(caseDir: string): Promise<string> {
  return [...(await coreDocuments(caseDir))].map(([name, json]) => `=== ${name}\n${json}`).join('');
}

export const LEVELS: Record<string, Level> = { core };
