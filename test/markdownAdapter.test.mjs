// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The markdown adapter, in a real `agent-pack bundle all` beside the mcp
 * adapter: agents and skills as markdown files, an index that lists them, the
 * root AGENTS.md left to the core — and the mcp adapter's empty emitters
 * accepted, its server registered.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const CLI = join(DIST, 'index.js');
const adapterUrl = name => pathToFileURL(join(DIST, 'adapters', name, 'index.js')).href;
const { MCP_CONFIG_FILE, SERVERS_KEY, SERVER_NAME } = await import(adapterUrl('mcp'));
const write = (path, lines) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `${lines.join('\n')}\n`, 'utf-8'); return path; };

const project = mkdtempSync(join(tmpdir(), 'ap-markdown-'));
try {
  write(join(project, 'agent-pack.config.mjs'), [
    `import markdown from ${JSON.stringify(adapterUrl('markdown'))};`,
    `import mcp from ${JSON.stringify(adapterUrl('mcp'))};`,
    "export default { libraryRoot: 'library', agentsDir: 'agents', adapters: [markdown(), mcp()] };",
  ]);
  write(join(project, 'library', 'skills', 'pdf-report.ap'), [
    'EXPORT SKILL pdf-report AS reporter:', '    ABOUT    turn a PDF into a short report', '    APPLIES  #reports', '    MANDATE  report the tables',
    '', 'EXPORT ROLE reporter:', '    ABOUT  a writer of reports', '    ALWAYS keep a report under one page',
  ]);
  for (const [name, about] of [['zeta-helper', 'helps: with colons too'], ['alpha-keeper', 'keeps short notes']]) {
    write(join(project, 'agents', 'standalone', `${name}.ap`), [
      `EXPORT AGENT ${name}:`, `    ABOUT    ${about}`, '    MANDATE  do the work',
    ]);
  }
  write(join(project, 'AGENTS.md'), ['# my own notes']);

  const bundle = () => spawnSync(process.execPath, [CLI, 'bundle', 'all'], { cwd: project, encoding: 'utf-8' });
  const first = bundle();
  assert.equal(first.status, 0, first.stdout + first.stderr);

  const markdownDir = join(project, '.agent-pack', 'markdown');
  const agent = readFileSync(join(markdownDir, 'agents', 'alpha-keeper.md'), 'utf-8');
  assert.ok(agent.startsWith('---\nname: alpha-keeper\ndescription: keeps short notes\n---\n'), agent);
  assert.ok(agent.includes('do the work'), 'the neutral body follows');
  assert.ok(existsSync(join(markdownDir, 'agents', 'zeta-helper.md')));
  const skill = readFileSync(join(markdownDir, 'skills', 'pdf-report', 'SKILL.md'), 'utf-8');
  assert.ok(skill.startsWith('---\nname: pdf-report\ndescription: turn a PDF into a short report\n---\n'), skill);

  const index = readFileSync(join(markdownDir, 'AGENTS.md'), 'utf-8');
  const alpha = index.indexOf('- [`alpha-keeper`](agents/alpha-keeper.md) — keeps short notes');
  const zeta = index.indexOf('- [`zeta-helper`](agents/zeta-helper.md) — helps: with colons too');
  assert.ok(alpha > 0 && zeta > alpha, `agents listed in name order:\n${index}`);
  assert.ok(index.includes('- [`pdf-report`](skills/pdf-report/SKILL.md) — turn a PDF into a short report'), index);
  assert.ok(index.includes('`.agent-pack/markdown/agents/`') && index.includes('`.agent-pack/markdown/skills/`'), 'where each is, in words');
  assert.ok(readFileSync(join(project, 'AGENTS.md'), 'utf-8').startsWith('# my own notes'), 'the root AGENTS.md is not the index');

  // the mcp adapter: no file of its own per agent, its server registered
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(project, MCP_CONFIG_FILE), 'utf-8'))[SERVERS_KEY]), [SERVER_NAME]);
  assert.ok(existsSync(join(project, '.agent-pack', 'apx', 'alpha-keeper.apx')), 'every agent still gets its apx');

  // a second build: the same index, the same .mcp.json
  const before = [readFileSync(join(markdownDir, 'AGENTS.md'), 'utf-8'), readFileSync(join(project, MCP_CONFIG_FILE), 'utf-8')];
  const second = bundle();
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.deepEqual([readFileSync(join(markdownDir, 'AGENTS.md'), 'utf-8'), readFileSync(join(project, MCP_CONFIG_FILE), 'utf-8')], before);

  console.log('markdown adapter: passed.');
} finally {
  rmSync(project, { recursive: true, force: true });
}
