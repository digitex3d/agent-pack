// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * Free blocks — `BODY:` … `:BODY`, `EXAMPLE:` … `:EXAMPLE` (src/regions.ts). The
 * reader reads nothing between the head and its closer, which stands alone at
 * exactly the head's indentation: the content is handed on as written, its
 * common margin aside — column 0 and blank lines included. A head with no
 * closer, and a closer with no head, are errors; a `{{…}}` read inside one
 * still is. The migration writes the closers (closeFreeBlocks, and
 * scripts/migrate-free-blocks.mjs around it).
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const { lex } = await import('../dist/src/lexer.js');
const { lintFile } = await import('../dist/src/lint.js');
const { parseTemplate } = await import('../dist/src/shapeCompiler.js');
const { closeFreeBlocks, collapseBlankRuns, freeLineRoles, FREE_BLOCKS, TEMPLATE_REGIONS } = await import('../dist/src/regions.js');
const { bundleAgentObject } = await import('../dist/src/compiler/index.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'ap-free-blocks-'));
const lib = join(tmp, 'library');
const write = (file, lines) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${lines.join('\n')}\n`); return file; };
const messages = (file, lines) => lintFile(file, `${lines.join('\n')}\n`).map(error => [error.line, error.message]);

try {
  // --- blocks.json declares them: BODY and EXAMPLE are free, SLOTS is not ---
  assert.deepEqual(FREE_BLOCKS, ['BODY', 'EXAMPLE']);
  assert.deepEqual(TEMPLATE_REGIONS, ['SLOTS', 'BODY', 'EXAMPLE']);

  // --- the lexer: every line between head and closer is a free token, nested beneath its head ---
  const source = ['TEMPLATE t:', '    BODY:', '        IF a', '', 'col zero: STEP', '    :BODY', '    ABOUT  t'];
  const tokens = lex(source.join('\n'));
  assert.deepEqual(tokens.map(token => token.kind), ['keyword', 'blockOpener', 'free', 'free', 'free', 'free', 'keyword']);
  assert.deepEqual(tokens.slice(2, 6).map(token => [token.indent, token.head, token.closes ?? false]),
    [[5, 'BODY', false], [5, 'BODY', false], [5, 'BODY', false], [5, 'BODY', true]], 'content and closer sit one level under the head, whatever their column');
  assert.equal(tokens[4].raw, 'col zero: STEP', 'the line as written');
  // A nested example's closer is deeper than the outer head: it closes nothing outside.
  const nested = ['    EXAMPLE:', 'TEMPLATE inner: TEXT "x"', '        EXAMPLE:', '            hi', '        :EXAMPLE', '    :EXAMPLE'];
  assert.deepEqual(freeLineRoles(nested).map(role => role.role), ['head', 'content', 'content', 'content', 'content', 'closer']);

  // --- the lint: content is read by no one; unclosed heads and stray closers are errors ---
  const template = lines => messages(join(lib, 'templates', 't.ap'), ['EXPORT TEMPLATE t:', '    ABOUT  t', '    SLOTS:', '        a: TEXT "a"', ...lines]);
  assert.deepEqual(template(['    BODY:', '        IF a', '        FLOW x', '            deeper', 'STPE at column zero', '', '    :BODY']), [], 'nothing between head and closer is read');
  assert.deepEqual(template(['    BODY:', '        {a}', '        IF a', '    EXAMPLE:', '        x', '    :EXAMPLE']),
    [[5, '`BODY:` is never closed — write `:BODY` alone on a line at the same indentation']], 'an unclosed head is one error, its content still unread');
  assert.deepEqual(template(['    BODY:', '        {a}', '    :BODY', '    :EXAMPLE'])[0],
    [8, '`:EXAMPLE` closes no `EXAMPLE:` — a closer stands alone at exactly the indentation of its head']);
  assert.deepEqual(template(['    BODY:', '        {a}', '        :BODY']),
    [[5, '`BODY:` is never closed — write `:BODY` alone on a line at the same indentation']], 'a closer at another indentation closes nothing');
  assert.deepEqual(template(['    BODY:', '        {a} for {{who}}', '    :BODY']), [[6, "a template's BODY is literal text — no `{{…}}` is read there"]], 'a read inside is still an error');

  // --- the text handed on: as written, its common margin aside ---
  assert.equal(parseTemplate(['TEMPLATE t:', '    SLOTS:', '        a: TEXT "a"', '    BODY:', '        {a}', '', '            deeper', '    :BODY'].join('\n')).bodyLayout, '{a}\n\n    deeper');
  assert.equal(parseTemplate(['TEMPLATE t:', '    SLOTS:', '        a: TEXT "a"', '    BODY:', '        {a}', 'zero', '    :BODY'].join('\n')).bodyLayout, '        {a}\nzero', 'a line at column 0 leaves the margin at 0');
  // A scalar type inside an example is content, never the template's own type.
  assert.equal(parseTemplate(['TEMPLATE t:', '    EXAMPLE:', 'TEMPLATE inner: TEXT "x"', '    :EXAMPLE'].join('\n')), null);

  // --- through a compile: an imported and an inline template, column 0 and blank lines kept ---
  write(join(lib, 'templates', 'note.ap'), ['EXPORT TEMPLATE note:', '    ABOUT  a note', '    SLOTS:', '        text: TEXT  "the note"', '    BODY:',
    '        note: {text}', '', 'col zero IF x', '            deeper', '    :BODY', '    EXAMPLE:', 'TEMPLATE inner: TEXT "x"', '        EXAMPLE:', '            nested',
    '        :EXAMPLE', '        note: hello', '    :EXAMPLE']);
  const agent = write(join(tmp, 'a.ap'), ['IMPORT note FROM @main.templates', '', 'EXPORT AGENT a AS r:', '    ABOUT    an agent', '    MANDATE  do the work',
    '    WHEN asked:', '        DO  write AS note', '', 'TEMPLATE inl:', '    ABOUT  inline', '    SLOTS:', '        v: TEXT  "v"', '    BODY:', 'v = {v}',
    '        indented', '    :BODY', '', 'ROLE r:', '    ABOUT   a worker', '    ALWAYS  do the work']);
  const { body, structure } = await bundleAgentObject({ agentName: 'a', agentFile: agent, agentDir: tmp, libraryRoot: lib, libraryRoots: [lib], libraries: { '@main': lib }, bundleConfig: { runtime: false } });
  assert.ok(body.includes('        note: {text}\n\ncol zero IF x\n            deeper\n'), body);
  assert.ok(body.includes('<example>\nTEMPLATE inner: TEXT "x"\n        EXAMPLE:\n            nested\n        :EXAMPLE\n        note: hello\n</example>'), body);
  assert.ok(body.includes('v = {v}\n        indented'), body);
  assert.equal(structure.templateNamed('inl').layout, 'v = {v}\n        indented');

  // Runs of blank lines, and column-0 lines a unit's own metadata would look like, are content too.
  const RAW_BODY = ['    BODY:', '        first {v}', '', '', '        after two blanks', 'ABOUT x', '# title', 'IMPORT a FROM b', '    :BODY'];
  write(join(lib, 'templates', 'raw.ap'), ['EXPORT TEMPLATE raw:', '    ABOUT  imported', '    SLOTS:', '        v: TEXT "v"', ...RAW_BODY]);
  const rawAgent = write(join(tmp, 'b.ap'), ['IMPORT raw FROM @main.templates', '', 'EXPORT AGENT b AS r:', '    ABOUT    an agent', '    MANDATE  do the work', '    WHEN asked:',
    '        DO  write AS raw', '', 'TEMPLATE inline-raw:', '    ABOUT  inline', '    SLOTS:', '        v: TEXT "v"', ...RAW_BODY, '', 'ROLE r:', '    ABOUT   a worker', '    ALWAYS  do the work']);
  const raw = await bundleAgentObject({ agentName: 'b', agentFile: rawAgent, agentDir: tmp, libraryRoot: lib, libraryRoots: [lib], libraries: { '@main': lib }, bundleConfig: { runtime: false } });
  for (const name of ['raw', 'inline-raw']) {
    assert.equal(raw.structure.templateNamed(name).layout, '        first {v}\n\n\n        after two blanks\nABOUT x\n# title\nIMPORT a FROM b', name);
  }

  // The one blank-run collapse every pass uses: outside free blocks as the old `\n{3,}` → `\n\n`, inside them nothing.
  assert.equal(collapseBlankRuns('a\n\n\n\nb\n    BODY:\n        x\n\n\n        y\n    :BODY\n\n\nc'), 'a\n\nb\n    BODY:\n        x\n\n\n        y\n    :BODY\n\nc');
  assert.equal(collapseBlankRuns('\n\n\na\n\n\n'), '\n\na\n\n', 'as the old replace at both ends');

  // --- the migration: closers where indentation ended the block, idempotent, nested heads left alone ---
  const old = ['TEMPLATE t:', '    SLOTS:', '        a: TEXT "a"', '    BODY:', '        {a}', '', '    EXAMPLE:', '        TEMPLATE inner:', '            BODY:', '                x', '        tail', '', '', 'ROLE r:'].join('\n');
  const migrated = closeFreeBlocks(old);
  assert.equal(migrated.text, ['TEMPLATE t:', '    SLOTS:', '        a: TEXT "a"', '    BODY:', '        {a}', '    :BODY', '', '    EXAMPLE:', '        TEMPLATE inner:', '            BODY:', '                x',
    '        tail', '    :EXAMPLE', '', '', 'ROLE r:'].join('\n'), 'after the last line that is not blank; the nested head is content');
  assert.deepEqual(migrated.closed, [{ line: 4, key: 'BODY' }, { line: 7, key: 'EXAMPLE' }]);
  assert.deepEqual(closeFreeBlocks(migrated.text), { text: migrated.text, closed: [] }, 'a second run changes nothing');
  assert.equal(closeFreeBlocks('TEMPLATE t:\r\n    BODY:\r\n        x\r\n').text, 'TEMPLATE t:\r\n    BODY:\r\n        x\r\n    :BODY\r\n', 'line endings kept');
  assert.equal(closeFreeBlocks('    BODY:\nROLE r:').text, '    BODY:\n    :BODY\nROLE r:', 'an empty block is closed right under its head');

  // --- the script: --check lists and exits 1, a run writes, a second --check finds nothing ---
  const file = write(join(tmp, 'migrate', 't.ap'), old.split('\n'));
  const script = join(ROOT, 'scripts', 'migrate-free-blocks.mjs');
  assert.throws(() => execFileSync('node', [script, '--check', join(tmp, 'migrate')], { encoding: 'utf-8' }), error => /t\.ap: 2 closer\(s\) — BODY: line 4, EXAMPLE: line 7/.test(error.stdout) && error.status === 1);
  assert.equal(readFileSync(file, 'utf-8'), `${old}\n`, '--check writes nothing');
  assert.match(execFileSync('node', [script, join(tmp, 'migrate')], { encoding: 'utf-8' }), /1 file\(s\) changed/);
  assert.equal(readFileSync(file, 'utf-8'), `${migrated.text}\n`);
  assert.match(execFileSync('node', [script, '--check', join(tmp, 'migrate')], { encoding: 'utf-8' }), /0 file\(s\) to change/);

  console.log('free block tests passed.');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
