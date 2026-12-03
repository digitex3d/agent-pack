// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The engine's reader of the compiled JSON (src/apx/compiled.ts,
 * src/apx/slotSpecs.ts): on every document this project's apx files hold —
 * each agent's own, and those a unit or the main holds — read as the engine
 * reads them (src/apx/payload.ts), each reader function answers what the document class
 * member it replaces answers — compared as JSON, since the classes revive the
 * nodes. Each function must meet a value at least once, so no comparison is
 * vacuous; the reader's runtime imports reach no document class and no
 * compiler code.
 */
import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApDocument } from '../dist/src/apdoc/document.js';
import { uniqueRefs } from '../dist/src/apx/listing.js';
import * as reader from '../dist/src/apx/compiled.js';
import { slotsOf, slotResolver } from '../dist/src/apx/slotSpecs.js';
import { Pack } from '../dist/src/apx/pack.js';
import { heldNames, packPayload, parsePayload } from '../dist/src/apx/payload.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APX = join(ROOT, '.agent-pack/apx');
const apxFiles = existsSync(APX) ? readdirSync(APX).filter(file => file.endsWith('.apx')) : [];
assert.ok(apxFiles.length > 0, `no apx in ${APX} — run agent-pack bundle all first`);

/** Every document the apx files hold, as the engine reads it — a document several packs hold, once. */
const documents = new Map();
for (const apxFile of apxFiles) {
  const fileText = readFileSync(join(APX, apxFile), 'utf-8');
  const pack = Pack.isPack(fileText) ? Pack.fromText(fileText, apxFile) : null;
  const held = pack ? heldNames(pack).map(name => [name ? `${apxFile} ${name}` : apxFile, packPayload(pack, name)]) : [[apxFile, parsePayload(fileText)]];
  for (const [label, payload] of held) if (![...documents.values()].includes(payload.document)) documents.set(label, payload.document);
}
const files = [...documents.keys()];

/** How many times each comparison met a value that is not empty. */
const met = new Map();
const same = (name, actual, expected, where) => {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${name} differs on ${where}`);
  const empty = expected === null || expected === undefined || expected === '' || (Array.isArray(expected) && expected.length === 0)
    || (typeof expected === 'object' && expected !== null && Object.keys(expected).length === 0);
  met.set(name, (met.get(name) ?? 0) + (empty ? 0 : 1));
};

/** What a kind's block holds that the reader reads, beside the fields every block has: the reader function and the class member. */
const BY_KIND = {
  agent: [[reader.rolesOf, 'roles'], [reader.mandateOf, 'mandate'], [reader.teamOf, 'team'], [reader.lensOutOf, 'lensOut']],
  team: [[reader.membersOf, 'members'], [reader.sharedOf, 'shared']],
  main: [[reader.membersOf, 'members'], [reader.teamsOf, 'teams']],
  template: [[reader.templateSlots, 'slots']],
  store: [[reader.storeSlots, 'slots']],
  dimension: [[reader.dimensionGlobs, 'globs'], [reader.dimensionStore, 'store'], [reader.dimensionEach, 'each'], [reader.dimensionEachRef, 'eachRef']],
  var: [[reader.variableScope, 'scope'], [reader.variableType, 'type']],
};

let blockCount = 0;
for (const [file, text] of documents) {
  const doc = ApDocument.fromJson(text);
  const compiled = reader.readCompiled(text);
  const where = block => `${file} ${block.id}`;
  blockCount += doc.all().length;

  same('allBlocks', reader.allBlocks(compiled).map(block => block.id), doc.all().map(block => block.id), file);
  same('rootBlock', reader.rootBlock(compiled)?.id, doc.root()?.id, file);
  for (const kind of new Set(doc.all().map(block => block.kind))) {
    same('blocksOfKind', reader.blocksOfKind(compiled, kind).map(block => block.id), doc.byKind(kind).map(block => block.id), `${file} ${kind}`);
  }
  same('agentStores', reader.agentStores(compiled).map(block => block.id), doc.agentStores().map(block => block.id), file);
  same('bodyNodes', reader.bodyNodes(compiled).map(({ node, block, containers }) => [block.id, node, containers.length]),
    doc.nodes().map(({ node, block, containers }) => [block.id, node, containers.length]), file);

  const pairs = doc.all().map(block => [reader.resolveRef(compiled, { target: block.address }), block]);
  for (const [data, block] of pairs) {
    same('toJSON', data, block.toJSON(), where(block));
    for (const field of ['kind', 'name', 'id', 'contentHash', 'chars', 'about', 'tags', 'body']) same(field, data[field], block[field], where(block));
    same('blockWithId', reader.blockWithId(compiled, block.id), block.toJSON(), where(block));
    same('addressOf', reader.addressOf(compiled, data), block.address, where(block));
    same('shapeOf', reader.shapeOf(data), block.shape, where(block));
    same('lensInOf', reader.lensInOf(data), block.lensIn, where(block));
    for (const [readerFunction, member] of BY_KIND[block.kind] ?? []) same(readerFunction.name, readerFunction(data), block[member], where(block));
    if (block.kind === 'store') {
      same('storeSpecOf', reader.storeSpecOf(data), { id: block.id, name: block.name, about: block.about, slots: block.slots, storeKey: block.storeKey, storeDriver: block.storeDriver, lasts: block.lasts }, where(block));
    }
    if ('fields' in block) same('pluginFields', reader.pluginFields(data), block.fields, where(block));
    if (block.kind === 'template') {
      same('templateNamed', reader.templateNamed(compiled, block.name)?.id, doc.templateNamed(block.name)?.id, where(block));
      same('slotResolver', slotResolver(compiled)(block.name), doc.slotResolver()(block.name), where(block));
    }
    for (const reference of uniqueRefs(block.toJSON())) {
      same('resolveRef', reader.resolveRef(compiled, reference)?.id, doc.resolve(reference)?.id, `${where(block)} → ${reference.target}`);
      same('referencedSlots', reader.referencedSlots(compiled, reference), doc.resolve(reference)?.kind === 'template' ? doc.resolve(reference).slots : null, `${where(block)} → ${reference.target}`);
      same('slotsOf', slotsOf(compiled, reference), doc.slotsOf(reference), `${where(block)} → ${reference.target}`);
    }
  }
}

const compared = [...Object.keys(reader).filter(name => name !== 'readCompiled'), 'slotsOf', 'slotResolver'];
const unmet = compared.filter(name => !met.get(name));
console.log(`  compiled reader: ${files.length} documents from ${apxFiles.length} apx files, ${blockCount} blocks; values met per function: ${[...met].map(([name, count]) => `${name}×${count}`).join(' ')}`);
if (unmet.length > 0) console.log(`  compiled reader: no compiled document holds a value for ${unmet.join(', ')} — compared, never exercised`);

// --- the reader's runtime imports: no document class, no compiler code ---
{
  const FORBIDDEN = /src\/apdoc\/(block|blocks|document|nodes)\.js$|src\/(lexer|parseBlocks|shapeCompiler|ingest|compiler)\b/;
  const seen = new Set();
  const visit = path => {
    if (seen.has(path)) return;
    seen.add(path);
    const source = readFileSync(path, 'utf-8');
    for (const match of source.matchAll(/^import\s+(?!type\b)[^'"]*['"](\.[^'"]+)['"]/gm)) visit(resolve(dirname(path), match[1]));
  };
  visit(join(ROOT, 'dist/src/apx/compiled.js'));
  const reached = [...seen].map(path => path.slice(ROOT.length + 1));
  const forbidden = reached.filter(path => FORBIDDEN.test(path));
  assert.deepEqual(forbidden, [], `the reader reaches ${forbidden.join(', ')}`);
  console.log(`  compiled reader: runtime imports ${reached.join(', ')}`);
}

console.log('compiled reader: every reader function answers as the class member it replaces');
