// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The markdown ADAPTER — the agents and skills as plain markdown files, for a
 * harness that has no native form of its own, or none agent-pack knows:
 *   .agent-pack/markdown/agents/<name>.md        — one agent per file
 *   .agent-pack/markdown/skills/<name>/SKILL.md  — one skill per folder, as every harness with skills reads it
 *   .agent-pack/markdown/AGENTS.md               — the index: where each is, and what it is for
 * Each file is a `name` and `description` frontmatter (the block's ABOUT), then
 * the neutral body. The index is written once per build, after every agent,
 * from the files the folder holds, in name order. The root AGENTS.md stays the
 * project context's: no project pointer.
 *
 * The harness adapters write markdown too, each in its harness's own place:
 * claude-code and claude-code-apx (`.claude/agents/<name>.md`, skills in
 * `.claude/skills/<name>/SKILL.md`), opencode (`.opencode/agents/<name>.md`,
 * skills in `.agents/skills/`), codex (skills in `.agents/skills/`, its agents
 * as TOML) and cursor (rules, `.mdc`).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AdapterPlugin, AgentBundle, Emitter } from '../types.js';
import { DESCRIPTION_KEY, SKILL_FILE, buildSkillFrontmatter, makeClaudeSkillEmitter } from '../skill-frontmatter.js';
import { writeWhenChanged } from '../project-file.js';
import { RUNTIME_DIR } from '../../src/apx/paths.js';
import { fill } from '../../src/formulas.js';

/** Where the adapter writes, from the project root. */
const MARKDOWN_DIR = `${RUNTIME_DIR}/markdown`;
const AGENTS_FOLDER = 'agents';
const SKILLS_FOLDER = 'skills';
const MD_EXTENSION = '.md';
const ENCODING = 'utf-8';

/** The index, from the project root. */
const INDEX_FILE = `${MARKDOWN_DIR}/AGENTS.md`;

/** The frontmatter line the index reads a file's description from. */
const DESCRIPTION_RE = new RegExp(`^${DESCRIPTION_KEY}: (.*)$`, 'm');
const FRONTMATTER_FENCE = '\n---\n';

const SAY = {
  title: '# Agents and skills',
  written: 'Written by agent-pack (adapter markdown) — do not edit: `agent-pack bundle all` writes it again.',
  agents: '## Agents',
  agentsAre: 'Each agent is one file in `{folder}/`: read it whole, then act as that agent.',
  skills: '## Skills',
  skillsAre: 'Each skill is one folder in `{folder}/`, its instructions in `{file}`: load it when a task fits its description.',
  entry: '- [`{name}`]({link}) — {description}',
  none: '(none)',
};

/** An agent's file: the `name` and `description` frontmatter a skill has — what the index reads back — then the neutral body. */
const agentEmitter: Emitter<AgentBundle> = (agent, context) => [{
  path: resolve(context.projectRoot, MARKDOWN_DIR, AGENTS_FOLDER, `${agent.name}${MD_EXTENSION}`),
  content: buildSkillFrontmatter(agent) + agent.body,
}];

/** One file the index lists: its name, its path from the index, its description. */
interface Listed { name: string; link: string; description: string }

/** The description in a file's frontmatter — '' when it has none. */
function descriptionIn(text: string): string {
  const [frontmatter] = text.split(FRONTMATTER_FENCE);
  const found = DESCRIPTION_RE.exec(frontmatter);
  return found?.[1] ?? '';
}

/** The files of one folder of the adapter, in name order: `fileOf` names an entry and says where its file is, null when it holds none. */
function listed(root: string, folder: string, fileOf: (entry: string) => { name: string; link: string } | null): Listed[] {
  const directory = resolve(root, folder);
  if (!existsSync(directory)) return [];
  const entries = readdirSync(directory);
  entries.sort();
  return entries.flatMap(entry => {
    const file = fileOf(entry);
    if (file === null) return [];
    const path = resolve(root, file.link);
    if (!existsSync(path)) return [];
    const text = readFileSync(path, ENCODING);
    return [{ ...file, description: descriptionIn(text) }];
  });
}

/** One section of the index: its heading, what its files are, then one line per file. */
function section(heading: string, intro: string, entries: Listed[]): string[] {
  const lines = entries.map(entry => fill(SAY.entry, { ...entry }));
  return [heading, '', intro, '', ...(lines.length > 0 ? lines : [SAY.none]), ''];
}

/** The index's text, from the files the adapter's folder holds. */
function indexText(projectRoot: string): string {
  const root = resolve(projectRoot, MARKDOWN_DIR);
  const agents = listed(root, AGENTS_FOLDER, entry => (entry.endsWith(MD_EXTENSION)
    ? { name: entry.slice(0, -MD_EXTENSION.length), link: `${AGENTS_FOLDER}/${entry}` }
    : null));
  const skills = listed(root, SKILLS_FOLDER, entry => ({ name: entry, link: `${SKILLS_FOLDER}/${entry}/${SKILL_FILE}` }));
  return [
    SAY.title, '', SAY.written, '',
    ...section(SAY.agents, fill(SAY.agentsAre, { folder: `${MARKDOWN_DIR}/${AGENTS_FOLDER}` }), agents),
    ...section(SAY.skills, fill(SAY.skillsAre, { folder: `${MARKDOWN_DIR}/${SKILLS_FOLDER}`, file: SKILL_FILE }), skills),
  ].join('\n');
}

/** Write the index when its text changed. */
function writeIndex(projectRoot: string): { touched: string[]; problem: string | null } {
  const text = indexText(projectRoot);
  const written = writeWhenChanged(resolve(projectRoot, INDEX_FILE), text);
  return { touched: written ? [INDEX_FILE] : [], problem: null };
}

export default function markdownAdapter(): AdapterPlugin {
  return {
    type: 'adapter',
    apiVersion: 2,
    name: 'markdown',
    emitters: { agent: agentEmitter, skill: makeClaudeSkillEmitter(`${MARKDOWN_DIR}/${SKILLS_FOLDER}`) },
    projectSettings: projectRoot => writeIndex(projectRoot),
  };
}
