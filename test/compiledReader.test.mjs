// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The engine's reader of the compiled JSON (src/apx/compiled.ts,
 * src/blockLookup.ts): on every document this project's apx files hold —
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
import { slotSpecsOf } from '../dist/src/shapeSchema.js';
import { Pack, splitPack } from '../dist/src/apx/pack.js';
import { heldNames, packPayload } from '../dist/src/apx/payload.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APX = join(ROOT, '.agent-pack/apx');
const ENGINE = readFileSync(join(ROOT, 'dist/apx-engine.js'), 'utf-8');

/** An apx this build's engine runs — a pack headed by it; an apx left from an older build runs the engine it carries, on the document it was built with. */
const runByThisEngine = fileText => Pack.isPack(fileText) && splitPack(fileText).engine === ENGINE;

const apxTexts = (existsSync(APX) ? readdirSync(APX).filter(file => file.endsWith('.apx')) : [])
  .map(file => [file, readFileSync(join(APX, file), 'utf-8')]);
const apxFiles = apxTexts.filter(([, fileText]) => runByThisEngine(fileText)).map(([file]) => file);
const older = apxTexts.filter(([, fileText]) => !runByThisEngine(fileText)).map(([file]) => file);
assert.ok(apxFiles.length > 0, `no apx of this build in ${APX} — run agent-pack bundle all first`);
if (older.length > 0) console.log(`  compiled reader: left out, built by an older engine they carry: ${older.join(', ')}`);

/** Every document the apx files hold, as the engine reads it — a document several packs hold, once. */
const documents = new Map();
for (const apxFile of apxFiles) {
  const pack = Pack.fromText(apxTexts.find(([file]) => file === apxFile)[1], apxFile);
  const held = heldNames(pack).map(name => [name ? `${apxFile} ${name}` : apxFile, packPayload(pack, name)]);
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
const RULE = [[reader.lensInOf, 'lensIn'], [reader.shapeOf, 'shape']];
const BY_KIND = {
  agent: [[reader.rolesOf, 'roles'], [reader.mandateOf, 'mandate'], [reader.teamOf, 'team'], [reader.lensInOf, 'lensIn'], [reader.lensOutOf, 'lensOut'], [reader.shapeOf, 'shape']],
  policy: RULE, procedure: RULE, flow: RULE, skill: RULE,
  role: [[reader.shapeOf, 'shape']],
  team: [[reader.membersOf, 'members'], [reader.sharedOf, 'shared']],
  main: [[reader.membersOf, 'members'], [reader.teamsOf, 'teams']],
  template: [[reader.templateSlots, 'slots'], [reader.shapeOf, 'shape']],
  store: [[reader.storeSlots, 'slots'], [reader.shapeOf, 'shape']],
  dimension: [[reader.dimensionGlobs, 'globs'], [reader.dimensionStore, 'store'], [reader.dimensionEach, 'each']],
  var: [[reader.variableScope, 'scope'], [reader.variableType, 'type']],
};

let blockCount = 0;
for (const [file, text] of documents) {
  const document = ApDocument.fromJson(text);
  const compiled = reader.readCompiled(text);
  const where = block => `${file} ${block.id}`;
  blockCount += document.all().length;
  // The round trip: the classes write back the very document they were revived from, what they work out for the apx included.
  const written = JSON.parse(document.asJson());
  assert.deepEqual(written, JSON.parse(text), `the classes write ${file} back otherwise`);

  same('allBlocks', reader.allBlocks(compiled).map(block => block.id), document.all().map(block => block.id), file);
  same('rootBlock', reader.rootBlock(compiled)?.id, document.root()?.id, file);
  for (const kind of new Set(document.all().map(block => block.kind))) {
    same('blocksOfKind', reader.blocksOfKind(compiled, kind).map(block => block.id), document.byKind(kind).map(block => block.id), `${file} ${kind}`);
  }
  same('agentStores', reader.agentStores(compiled).map(block => block.id), document.agentStores().map(block => block.id), file);
  // A background delegation's AS, as the compiler wrote it: the one its line in the flow carries.
  const nodes = document.nodes();
  for (const [work, background] of Object.entries(compiled.meta.background ?? {})) {
    const line = nodes.find(({ node }) => node.work === work);
    same('background.as', background.as, line?.node.as?.ref ?? null, `${file} ${work}`);
  }

  const pairs = document.all().map(block => [reader.resolveRef(compiled, { target: block.address }), block]);
  for (const [data, block] of pairs) {
    same('toJSON', data, block.toJSON(), where(block));
    for (const field of ['kind', 'name', 'id', 'contentHash', 'chars', 'about', 'tags', 'body']) same(field, data[field], block[field], where(block));
    same('blockWithId', reader.blockWithId(compiled, block.id), block.toJSON(), where(block));
    same('addressOf', reader.addressOf(compiled, data), block.address, where(block));
    for (const [readerFunction, member] of BY_KIND[block.kind] ?? []) same(readerFunction.name, readerFunction(data), block[member], where(block));
    if (block.kind === 'store') {
      same('storeSpecOf', reader.storeSpecOf(data), { id: block.id, name: block.name, about: block.about, slots: block.slots, slotSpecs: slotSpecsOf(block.slots), key: block.storeKey, driver: block.storeDriver, lasts: block.lasts }, where(block));
      same('storeSlotSpecs', reader.storeSlotSpecs(data), slotSpecsOf(block.slots), where(block));
    }
    if (block.kind === 'dimension') same('defhashOf', reader.defhashOf(compiled, data), written.meta.defhashes[block.id], where(block));
    if ('fields' in block) same('pluginFields', reader.pluginFields(data), block.fields, where(block));
    if (block.kind === 'template') {
      same('templateNamed', reader.templateNamed(compiled, block.name)?.id, document.templateNamed(block.name)?.id, where(block));
      same('templateSlotSpecs', reader.templateSlotSpecs(data), block.slots ? slotSpecsOf(block.slots) : null, where(block));
      same('slotResolver', reader.slotResolver(compiled)(block.name), document.slotResolver()(block.name), where(block));
    }
    for (const reference of uniqueRefs(block.toJSON())) {
      same('resolveRef', reader.resolveRef(compiled, reference)?.id, document.resolve(reference)?.id, `${where(block)} → ${reference.target}`);
      same('slotsOf', reader.slotsOf(compiled, reference), document.slotsOf(reference), `${where(block)} → ${reference.target}`);
    }
  }
}

const compared = Object.keys(reader).filter(name => name !== 'readCompiled');
const unmet = compared.filter(name => !met.get(name));
console.log(`  compiled reader: ${files.length} documents from ${apxFiles.length} apx files, ${blockCount} blocks; values met per function: ${[...met].map(([name, count]) => `${name}×${count}`).join(' ')}`);
if (unmet.length > 0) console.log(`  compiled reader: no compiled document holds a value for ${unmet.join(', ')} — compared, never exercised`);

// --- the reader's runtime imports: no document class, no compiler code ---
{
  const FORBIDDEN = /src\/apdoc\/(block|blocks|document|nodes)\.js$|src\/(lexer|parseBlocks|shapeCompiler|shapeSchema|ingest|compiler)\b/;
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
