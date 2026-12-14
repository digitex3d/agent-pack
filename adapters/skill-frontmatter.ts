// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
import { resolve } from 'node:path';
import type { Bundle, Emitter, SkillBundle } from './types.js';
import { serializeFrontmatter } from '../src/primitives.js';

/** The frontmatter key of a block's description — what a harness, or an index, reads back. */
export const DESCRIPTION_KEY = 'description';

/** The file every harness with skills reads a skill from, in the skill's own folder. */
export const SKILL_FILE = 'SKILL.md';

/** The description a harness picks a skill by: its ABOUT, else its name. */
export function descriptionOf(bundle: Bundle): string {
  return bundle.metadata.get('ABOUT')?.[0] ?? bundle.name;
}

/** A block's `name` and `description` frontmatter — every harness that has skills reads the same two fields in `SKILL.md`. */
export function buildSkillFrontmatter(bundle: Bundle): string {
  return serializeFrontmatter([
    { key: 'name', value: bundle.name },
    { key: DESCRIPTION_KEY, value: descriptionOf(bundle) },
  ]);
}

/** A skill's `SKILL.md`, in `skillsDir/<name>/`: the frontmatter, then `body` — the compiled definition by default. */
export function makeClaudeSkillEmitter(skillsDir: string, body: (skill: SkillBundle) => string = skill => skill.body): Emitter<SkillBundle> {
  return (skill, context) => [{
    path: resolve(context.projectRoot, skillsDir, skill.name, SKILL_FILE),
    content: buildSkillFrontmatter(skill) + body(skill),
  }];
}
