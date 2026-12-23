// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * What the compiler holds of a line's shape: only a line that ends with `:` has
 * more-indented lines beneath it (a SLOTS field its rules, a rule its criteria,
 * as blocks.json's `beneath` says); a tab in the indentation and a step back to
 * a level no line above opened are errors; any indentation step is accepted.
 * A line's length is no compile error.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { lintFile, checkVocabulary } = await import('../dist/src/lint.js');
const { loadConfig } = await import('../dist/src/config.js');
const { FORMULAS, fill } = await import('../dist/src/formulas.js');

const errors = (file, lines) => lintFile(file, `${lines.join('\n')}\n`).map(error => [error.line, error.message]);
const vocabulary = lines => checkVocabulary('x.ap', `${lines.join('\n')}\n`).map(error => [error.line, error.message]);
const SAY = FORMULAS.messages.layout;
const beneath = written => fill(SAY.linesBeneath, { written });

const tmp = mkdtempSync(join(tmpdir(), 'ap-head-rule-'));
try {
  // --- a colon-less line with lines beneath: FLOW, DELEGATE, EACH, a prose line ---
  assert.deepEqual(vocabulary(['FLOW ship', '    STEP s:', '        DO  x']), [[1, beneath('FLOW ship')]]);
  assert.deepEqual(vocabulary(['FLOW ship:', '    STEP s:', '        DELEGATE review it BY builder', '            DO  read it']), [[3, beneath('DELEGATE review it BY builder')]]);
  assert.deepEqual(vocabulary(['FLOW ship:', '    STEP s:', '        EACH file IN {{files}} MAX 3', '            DELEGATE read it BY builder']), [[3, beneath('EACH file IN {{files}} MAX 3')]]);
  assert.deepEqual(vocabulary(['ROLE r:', '    ABOUT  r', '    a line of prose', '        more beneath it']), [[3, beneath('a line of prose')]]);
  // The same lines with their colon, or not indented, are clean.
  assert.deepEqual(vocabulary(['FLOW ship:', '    STEP s:', '        DELEGATE review it BY builder:', '            DO  read it']), []);
  assert.deepEqual(vocabulary(['ROLE r:', '    ABOUT  r', '    a line of prose:', '        more beneath it']), []);
  assert.deepEqual(vocabulary(['ROLE r:', '    ABOUT  r', '    a line of prose', '    more beside it']), []);
  // A VAR keeps its own hint; IF keeps its own message, body or not.
  assert.deepEqual(vocabulary(['AGENT a:', '    VAR x', '        DO  z']), [[2, fill(SAY.varBeneath, { written: 'VAR x' })]]);
  assert.deepEqual(vocabulary(['ROLE r:', '    IF a', '        DO  z']), [[2, 'IF opens a block — write `IF <condition>:`']]);

  // --- SLOTS: a field holds its rules, a rule its criteria; nothing else holds anything ---
  const slots = lines => errors(join(tmp, 'templates', 't.ap'), ['EXPORT TEMPLATE t:', '    ABOUT  t', '    SLOTS:', ...lines]);
  assert.deepEqual(slots(['        a: TEXT "a"', '            MUST  be short', '                YES  it is one line', '                NO   it wraps']), []);
  assert.deepEqual(slots(['        a: TEXT "a"', '            b: TEXT "b"']), [[4, beneath('a: TEXT "a"')]], 'a field holds no field');
  assert.deepEqual(slots(['        a: TEXT "a"', '            MUST  be short', '                MUST  be shorter']), [[5, beneath('MUST  be short')]], 'a rule holds no rule');
  assert.deepEqual(slots(['        a: TEXT "a"', '            YES  something']), [[4, beneath('a: TEXT "a"')]], 'a field holds no criterion');
  assert.deepEqual(slots(['        a: TEXT "a"', '            MUST  be short', '                YES  something', '                    NO  else']), [[6, beneath('YES  something')]], 'a criterion holds nothing');

  // --- indentation: a tab, a step back to no level; any step width is fine ---
  assert.deepEqual(vocabulary(['ROLE r:', '\tABOUT  r']), [[2, SAY.tabInMargin]]);
  assert.deepEqual(vocabulary(['ROLE r:', '    WHEN a:', '        DO  x', '      DO  y']),
    [[4, fill(SAY.stepsBack, { indent: 6 })]]);
  assert.deepEqual(vocabulary(['ROLE r:', '  WHEN a:', '    DO  x', '  WHEN b:', '        DO  y', '  ABOUT  r']), [], 'a step of 2, of 4, mixed: style, not an error');
  assert.deepEqual(vocabulary(['ROLE r:', '    BODY:', '\ttabbed content', '  any step', '    :BODY']), [], "a free block's content keeps its own indentation");

  // --- a line's length: no error, and the old `maxLineLength` option is accepted and ignored ---
  assert.deepEqual(errors(join(tmp, 'roles', 'r.ap'), ['EXPORT ROLE r:', '    ABOUT  r', `    ALWAYS  ${'word '.repeat(60)}`]), []);
  writeFileSync(join(tmp, 'agent-pack.config.mjs'), "export default { libraryRoot: 'library', lint: { maxLineLength: 20 } };\n");
  const prior = process.cwd();
  process.chdir(tmp);
  try {
    const config = await loadConfig([]);
    assert.equal('lint' in config, false, 'a config naming `lint` still loads; the key is ignored');
  } finally {
    process.chdir(prior);
  }

  console.log('head rule, indentation and line length tests passed.');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
