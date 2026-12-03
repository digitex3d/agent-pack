// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * A conditional or loop head always ends with its colon — `IF <condition>:`,
 * `ELSE IF <condition>:`, `ELSE:`, `UNTIL <condition>:` and their checked forms.
 * The colon-less forms are errors that name the rewrite, in every file kind and
 * at compile time; `ELSE:` is the one form of a plain else, read as the second
 * branch of the IF before it.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { lintFile } = await import('../dist/src/lint.js');
const { lex } = await import('../dist/src/lexer.js');
const { bundleAgentObject } = await import('../dist/src/compiler/index.js');

const ELSE_BARE = 'ELSE opens a block — write `ELSE:`';
const ELSE_TEXT = 'ELSE takes no condition — write `ELSE:`, or `ELSE IF <condition>:`';
const ELSE_IF = 'ELSE IF opens a block — write `ELSE IF <condition>:`';
const IF_BARE = 'IF opens a block — write `IF <condition>:`';
const UNTIL_BARE = 'UNTIL opens a block — write `UNTIL <condition>:`';

const tmp = mkdtempSync(join(tmpdir(), 'ap-head-colon-'));
const lib = join(tmp, 'library');
mkdirSync(lib);

/** The errors of a procedure file whose body is `lines`, as [line, message]. */
const procedure = (...lines) => lintFile(join(lib, 'procedures', 'p.ap'), ['EXPORT PROCEDURE p:', '    ABOUT  a procedure', ...lines, ''].join('\n'))
  .map(error => [error.line, error.message]);
/** The errors a compilation of agent `a`, whose WHEN body is `lines`, fails with — '' when it compiles. */
const compile = async lines => {
  const file = join(tmp, 'a.ap');
  writeFileSync(file, ['EXPORT AGENT a AS a-role:', '    ABOUT    an agent', '    MANDATE  do the work', '    WHEN asked:', ...lines, '',
    'ROLE a-role:', '    ABOUT   a worker', '    ALWAYS  do the work', ''].join('\n'));
  return bundleAgentObject({ agentName: 'a', agentFile: file, agentDir: tmp, libraryRoot: lib, libraryRoots: [lib], libraries: { '@main': lib }, bundleConfig: { runtime: false } });
};
const compileError = async lines => { try { await compile(lines); return ''; } catch (error) { return error.message; } };

try {
  // --- the lexer: `ELSE:` is the ELSE keyword, its colon in its rest — a block head like `IF a:` ---
  assert.deepEqual(lex('    ELSE:').map(token => [token.kind, token.keyword, token.rest]), [['keyword', 'ELSE', ':']]);
  assert.deepEqual(lex('    ELSE').map(token => [token.kind, token.keyword, token.rest]), [['keyword', 'ELSE', '']], 'a bare ELSE still lexes, so the lint names it');

  // --- the lint: the one form is clean, each colon-less head names its rewrite ---
  const branches = ['    IF a holds:', '        DO  one', '    ELSE IF b holds:', '        DO  two', '    ELSE:', '        DO  three', '    UNTIL c holds:', '        DO  four'];
  assert.deepEqual(procedure(...branches), [], 'IF, ELSE IF, ELSE and UNTIL with their colon lint clean');
  assert.deepEqual(procedure('    IF a holds:', '        DO  one', '    ELSE', '        DO  two'), [[5, ELSE_BARE]]);
  assert.deepEqual(procedure('    IF a holds', '        DO  one'), [[3, IF_BARE]]);
  assert.deepEqual(procedure('    UNTIL a holds', '        DO  one'), [[3, UNTIL_BARE]]);
  assert.deepEqual(procedure('    IF a holds:', '        DO  one', '    ELSE IF b holds', '        DO  two'), [[5, ELSE_IF]]);
  assert.deepEqual(procedure('    IF a holds:', '        DO  one', '    ELSE b holds:', '        DO  two'), [[5, ELSE_TEXT]], 'an ELSE holds no condition of its own');
  // A checked head is told its own form.
  assert.deepEqual(procedure('    IF! a holds', '        DO  one'), [[3, 'IF! opens a block — write `IF! <condition>:`']]);
  // `ELSE:` keeps every check a bare ELSE had: right after an IF, a body beneath.
  assert.deepEqual(procedure('    ELSE:', '        DO  two'), [[3, 'ELSE must follow an IF in the same body']]);
  assert.deepEqual(procedure('    IF a holds:', '        DO  one', '    ELSE:'), [[5, 'IF/ELSE block body must be indented (Python-style): "ELSE:"']]);
  // Every file kind: a role, a flow's step in a team's file.
  const role = lines => lintFile(join(lib, 'roles', 'r.ap'), ['EXPORT ROLE r:', '    ABOUT  a role', '    WHEN asked:', ...lines, ''].join('\n')).map(error => [error.line, error.message]);
  assert.deepEqual(role(['        IF a:', '            DO  one', '        ELSE:', '            DO  two']), []);
  assert.deepEqual(role(['        IF a', '            DO  one', '        ELSE', '            DO  two']), [[4, IF_BARE], [6, ELSE_BARE]]);

  // --- the compiler: `ELSE:` compiles as the else of its IF; a colon-less head fails the build ---
  const { body, structure } = await compile(['        IF a holds:', '            DO  one', '        ELSE:', '            DO  two']);
  assert.ok(body.includes('When asked:\n    If a holds:\n        Do one\n    Else:\n        Do two'), body);
  const [branch] = structure.all().find(block => block.kind === 'agent').body.find(node => node.type === 'when').body;
  assert.deepEqual([branch.type, branch.then.map(node => node.text), branch.else.map(node => node.text)], ['if', ['one'], ['two']]);
  for (const [lines, message] of [
    [['        IF a holds:', '            DO  one', '        ELSE', '            DO  two'], ELSE_BARE],
    [['        IF a holds', '            DO  one'], IF_BARE],
    [['        UNTIL a holds', '            DO  one'], UNTIL_BARE],
    [['        IF a holds:', '            DO  one', '        ELSE IF b holds', '            DO  two'], ELSE_IF],
  ]) {
    assert.ok((await compileError(lines)).includes(message), `the build fails on ${lines.find(line => !line.endsWith(':') && !/DO/.test(line))}`);
  }

  // --- the chain: IF, any ELSE IF, at most one ELSE — each ELSE right after its IF's body, in every file kind ---
  const BETWEEN = line => `ELSE must come right after the body of its IF — line ${line} stands between them`;
  const SECOND = 'an IF takes one ELSE — this one follows another ELSE: merge their bodies, or make the first one `ELSE IF <condition>:`';
  const ORPHAN = 'ELSE must follow an IF in the same body';
  /** The shapes the chain rejects, as body lines at `indent` — each with the errors it gets, lines counted from its first. */
  const shapes = indent => {
    const at = lines => lines.map(line => `${' '.repeat(indent)}${line}`);
    return [
      [at(['IF a:', '    DO  one', 'DO  between', 'ELSE:', '    DO  two']), [[3, 'BETWEEN']]],
      [at(['IF a:', '    DO  one', 'ELSE:', '    DO  two', 'ELSE:', '    DO  three']), [[4, 'SECOND']]],
      [at(['IF a:', '    DO  one', 'UNTIL b:', '    DO  loop', 'ELSE:', '    DO  two']), [[4, 'BETWEEN']]],
      [at(['DO  one', 'ELSE:', '    DO  two']), [[1, 'ORPHAN']]],
      [at(['IF a:', '    DO  one', 'DO  between', 'ELSE IF b:', '    DO  two']), [[3, 'BETWEEN']]],
    ];
  };
  /** The ELSE errors of a file whose shape starts at line `first`, as [line in the shape, which]. */
  const which = message => (message === ORPHAN ? 'ORPHAN' : message === SECOND ? 'SECOND' : message === BETWEEN(/line (\d+)/.exec(message)?.[1]) ? 'BETWEEN' : null);
  const chainErrors = (errors, first) => errors.filter(error => which(error.message)).map(error => [error.line - first, which(error.message)]);
  const kinds = {
    procedure: lines => [lintFile(join(lib, 'procedures', 'p.ap'), ['EXPORT PROCEDURE p:', '    ABOUT  a procedure', ...lines, ''].join('\n')), 3, 4],
    role: lines => [lintFile(join(lib, 'roles', 'r.ap'), ['EXPORT ROLE r:', '    ABOUT  a role', '    WHEN asked:', ...lines, ''].join('\n')), 4, 8],
    'agent WHEN': lines => [lintFile(join(tmp, 'a.ap'), ['EXPORT AGENT a AS a-role:', '    ABOUT    an agent', '    MANDATE  do the work', '    WHEN asked:', ...lines, ''].join('\n')), 5, 8],
    'skill WHEN': lines => [lintFile(join(tmp, 's.ap'), ['EXPORT SKILL s:', '    ABOUT    a skill', '    APPLIES  #s', '    MANDATE  do the work', '    WHEN asked:', ...lines, ''].join('\n')), 6, 8],
    'flow STEP': lines => [lintFile(join(tmp, 'flows', 'ship.ap'), ['# ship', '', 'ABOUT  ship it', '', 'FLOW ship:', '    STEP s:', ...lines, ''].join('\n')), 7, 8],
  };
  for (const [kind, lint] of Object.entries(kinds)) {
    const indent = lint([])[2];
    for (const [lines, expected] of shapes(indent)) {
      const [errors, first] = lint(lines);
      assert.deepEqual(chainErrors(errors, first), expected, `${kind}: ${lines.map(line => line.trim()).join(' / ')}`);
    }
  }
  // ELSE stays optional, and a chain of ELSE IFs is one chain.
  assert.deepEqual(procedure('    IF a:', '        DO  one', '    DO  after'), []);
  assert.deepEqual(procedure('    IF a:', '        DO  one', '    ELSE IF b:', '        DO  two', '    ELSE IF c:', '        DO  three', '    ELSE:', '        DO  four'), []);
  // An ELSE IF takes a plain condition: its checked and starred forms are errors, not half-supported.
  assert.deepEqual(procedure('    IF a:', '        DO  one', '    ELSE IF! b:', '        DO  two'),
    [[5, '`ELSE IF!` is not allowed — an ELSE IF takes a plain condition: write `ELSE:` with `IF! <condition>:` beneath']]);
  assert.deepEqual(procedure('    IF a:', '        DO  one', '    ELSE IF* b:', '        DO  two'),
    [[5, '`ELSE IF*` is not allowed — an ELSE IF takes a plain condition: write `ELSE:` with `IF* <condition>:` beneath']]);

  // --- ELSE IF compiles as an ELSE holding an IF; the ELSE after it is that IF's ---
  {
    const { body: nested, structure: doc } = await compile(['        IF a holds:', '            DO  one', '        ELSE IF b holds:', '            DO  mid', '        ELSE:', '            DO  two']);
    assert.ok(nested.includes('When asked:\n    If a holds:\n        Do one\n    Else:\n        If b holds:\n            Do mid\n        Else:\n            Do two'), nested);
    const [outer] = doc.all().find(block => block.kind === 'agent').body.find(node => node.type === 'when').body;
    const [inner] = outer.else;
    assert.deepEqual([outer.condition, inner.type, inner.condition, inner.then.map(node => node.text), inner.else.map(node => node.text)],
      ['a holds', 'if', 'b holds', ['mid'], ['two']]);
    // It reads as the hand-written nested form, byte for byte.
    const { body: written } = await compile(['        IF a holds:', '            DO  one', '        ELSE:', '            IF b holds:', '                DO  mid', '            ELSE:', '                DO  two']);
    assert.equal(nested, written, 'ELSE IF compiles as ELSE holding an IF');
  }
  {
    const { body: chain } = await compile(['        IF a holds:', '            DO  one', '        ELSE IF b holds:', '            DO  two', '        ELSE IF c holds:', '            DO  three', '        ELSE:', '            DO  four', '        DO  after']);
    assert.ok(chain.includes([
      'When asked:', '    If a holds:', '        Do one', '    Else:', '        If b holds:', '            Do two', '        Else:',
      '            If c holds:', '                Do three', '            Else:', '                Do four', '    Do after',
    ].join('\n')), chain);
  }

  console.log('head colon tests passed.');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
