#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * Writes the closer of every free block that has none — `:BODY` under `BODY:`,
 * `:EXAMPLE` under `EXAMPLE:` — in the given `.ap` files, and in every `.ap` file
 * under the given folders. The block ends where indentation ended it before
 * closers existed (src/regions.ts closeFreeBlocks); nothing else is touched, and
 * a file already closed is left as it is, so a second run changes nothing.
 *
 *   node scripts/migrate-free-blocks.mjs [--check] <file or folder>…
 *
 * `--check` writes nothing: it lists each file it would change, with its line
 * and head per closer, and exits 1 when there is any. Needs `npm run build`.
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { closeFreeBlocks } = await import(resolve(root, 'dist/src/regions.js'));

/** The folders a walk never enters: dependencies, version control, build outputs. */
const SKIPPED_FOLDERS = new Set(['node_modules', '.git', 'dist']);
const AP_SUFFIX = '.ap';
const CHECK_FLAG = '--check';

const args = process.argv.slice(2);
const check = args.includes(CHECK_FLAG);
const paths = args.filter(arg => arg !== CHECK_FLAG);
if (paths.length === 0) {
  console.error('usage: node scripts/migrate-free-blocks.mjs [--check] <file or folder>…');
  process.exit(2);
}

/** Every `.ap` file at `path`: the file itself, or those beneath the folder. */
function apFiles(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : apFiles(join(path, entry.name));
    return entry.name.endsWith(AP_SUFFIX) ? [join(path, entry.name)] : [];
  });
}

let changed = 0;
for (const file of paths.flatMap(path => apFiles(resolve(path)))) {
  const source = readFileSync(file, 'utf-8');
  const { text, closed } = closeFreeBlocks(source);
  if (closed.length === 0) continue;
  changed++;
  console.log(`${file}: ${closed.length} closer(s) — ${closed.map(head => `${head.key}: line ${head.line}`).join(', ')}`);
  if (!check) writeFileSync(file, text);
}
console.log(`${changed} file(s) ${check ? 'to change' : 'changed'}`);
if (check && changed > 0) process.exit(1);
