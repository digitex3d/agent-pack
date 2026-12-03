// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The compiled document as the engine reads its data — the `.ap.json` itself
 * (docs/reference/structured-format.md), the one contract between the compiler
 * and the engine. Every function reads the JSON alone: no document class, no
 * compiler code. An absent `args` key reads as the value a revived block holds
 * for it (src/apdoc/blocks.ts `fromData`). Text and logic — a block's views,
 * its perimeter — are still the classes' (src/apdoc).
 */
import type { ApBlockData, ApDocumentMeta, ApNode, ApRef, ApShape, ApSlot } from '../apdoc/types.js';
import type { VarScope } from '../vars.js';
import { DEFAULT_DRIVER, type StoreLifetime } from '../storeDrivers/types.js';
import type { StoreSpec } from './stores.js';

/** The kinds whose blocks the reader tells apart, each by its name. */
const KIND = { template: 'template', store: 'store', dimension: 'dimension', node: { in: 'in' } } as const;

/** What a block holds where its `args` say nothing — the values its revival gives it (src/apdoc/blocks.ts). */
const UNSAID = { scope: 'private', each: '', lasts: 'session' } as const;

/** A compiled document: its meta and its blocks, by address, the root first. */
export interface CompiledDocument {
  meta: ApDocumentMeta;
  blocks: Record<string, ApBlockData>;
}

/** A compiled document from its JSON text. */
export function readCompiled(text: string): CompiledDocument {
  const { meta, blocks } = JSON.parse(text) as CompiledDocument;
  return { meta, blocks };
}

/** Every block, in the document's order — the root first. */
export function allBlocks(document: CompiledDocument): ApBlockData[] {
  return Object.values(document.blocks);
}

/** The blocks of one kind, in the document's order. */
export function blocksOfKind(document: CompiledDocument, kind: string): ApBlockData[] {
  const blocks = allBlocks(document);
  return blocks.filter(block => block.kind === kind);
}

/** The block with this id, when the document holds it. */
export function blockWithId(document: CompiledDocument, id: string): ApBlockData | null {
  const blocks = allBlocks(document);
  return blocks.find(block => block.id === id) ?? null;
}

/** The block the document is rooted at: an agent, or a unit. */
export function rootBlock(document: CompiledDocument): ApBlockData | null {
  return document.blocks[document.meta.root] ?? null;
}

/** The block a reference points at, when the document holds it. */
export function resolveRef(document: CompiledDocument, reference: ApRef): ApBlockData | null {
  return document.blocks[reference.target] ?? null;
}

/** The address the document holds a block under — its key in `blocks`. */
export function addressOf(document: CompiledDocument, block: ApBlockData): string {
  const addresses = Object.keys(document.blocks);
  return addresses.find(address => document.blocks[address] === block) ?? '';
}

/** A template of the document, by name — or null. */
export function templateNamed(document: CompiledDocument, name: string): ApBlockData | null {
  const templates = blocksOfKind(document, KIND.template);
  return templates.find(block => block.name === name) ?? null;
}

/** The slots of the template a reference points at — null when it is no template of the document, or one without slots. */
export function referencedSlots(document: CompiledDocument, reference: ApRef): ApSlot[] | null {
  const target = resolveRef(document, reference);
  return target?.kind === KIND.template ? templateSlots(target) : null;
}

/**
 * The stores the agent itself works in: every store but those only a
 * dimension's `STORE` names — unless an `IN` names it too.
 */
export function agentStores(document: CompiledDocument): ApBlockData[] {
  const stores = blocksOfKind(document, KIND.store);
  const dimensions = blocksOfKind(document, KIND.dimension);
  const ofDimensions = new Set(dimensions.flatMap(dimension => {
    const store = dimensionStore(dimension);
    return store ? [store.target] : [];
  }));
  if (ofDimensions.size === 0) return stores;
  const nodes = bodyNodes(document);
  const inUse = new Set(nodes.flatMap(({ node }) => (node.type === KIND.node.in ? [node.store.target] : [])));
  return stores.filter(store => {
    const address = addressOf(document, store);
    return !ofDimensions.has(address) || inUse.has(address);
  });
}

/** Every node of each block's body, at any depth, with its block — a COMPUTE block's REQUIRE and ENSURE sections included. */
export function bodyNodes(document: CompiledDocument): { node: ApNode; block: ApBlockData; containers: ApNode[] }[] {
  const blocks = allBlocks(document);
  return blocks.flatMap(block => {
    const sections = block.args as { require?: ApNode[]; ensure?: ApNode[] };
    const nodes = [...(sections.require ?? []), ...block.body, ...(sections.ensure ?? [])];
    return [...walk(nodes)].map(entry => ({ ...entry, block }));
  });
}

/** Copy of src/apdoc/nodes.ts `walk`: every node at any depth, with the nodes containing it. */
function* walk(nodes: readonly ApNode[], containers: readonly ApNode[] = []): Generator<{ node: ApNode; containers: ApNode[] }> {
  for (const node of nodes) {
    yield { node, containers: [...containers] };
    for (const field of Object.values(node)) {
      if (Array.isArray(field) && field.length > 0 && typeof field[0] === 'object' && field[0] !== null && 'type' in field[0]) {
        yield* walk(field as ApNode[], [...containers, node]);
      }
    }
  }
}

// ------------------------------------------------------------------ args

/** A block's `AS` binding — a rule block's, a role's, a store's, a template's, an agent's. */
export function shapeOf(block: ApBlockData): ApShape | null {
  return (block.args.shape as ApShape | undefined) ?? null;
}

/** A block's `LENS-IN` binding — an agent's, a rule block's. */
export function lensInOf(block: ApBlockData): ApShape | null {
  return (block.args.lensIn as ApShape | undefined) ?? null;
}

/** An agent's `LENS-OUT` binding. */
export function lensOutOf(agent: ApBlockData): ApShape | null {
  return (agent.args.lensOut as ApShape | undefined) ?? null;
}

/** The roles an agent binds, in order. */
export function rolesOf(agent: ApBlockData): ApRef[] {
  return (agent.args.roles as ApRef[] | undefined) ?? [];
}

/** An agent's mandate. */
export function mandateOf(agent: ApBlockData): string | null {
  return (agent.args.mandate as string | undefined) ?? null;
}

/** The team an agent is a member of. */
export function teamOf(agent: ApBlockData): ApRef | null {
  return (agent.args.team as ApRef | undefined) ?? null;
}

/** The agents a unit holds — a team's members, the main's. */
export function membersOf(unit: ApBlockData): ApRef[] {
  return (unit.args.members as ApRef[] | undefined) ?? [];
}

/** The teams the main holds. */
export function teamsOf(main: ApBlockData): ApRef[] {
  return (main.args.teams as ApRef[] | undefined) ?? [];
}

/** A team's shared text. */
export function sharedOf(team: ApBlockData): string | null {
  return (team.args.shared as string | undefined) ?? null;
}

/** A template's slots — null for a scalar or a prose template. */
export function templateSlots(template: ApBlockData): ApSlot[] | null {
  return (template.args.slots as ApSlot[] | undefined) ?? null;
}

/** A store's slots. */
export function storeSlots(store: ApBlockData): ApSlot[] {
  return (store.args.slots as ApSlot[] | undefined) ?? [];
}

/** A store as the store API opens it (src/apx/stores.ts). */
export function storeSpecOf(store: ApBlockData): StoreSpec {
  return {
    id: store.id,
    name: store.name,
    about: store.about,
    slots: storeSlots(store),
    storeKey: (store.args.key as string | undefined) ?? null,
    storeDriver: (store.args.driver as string | undefined) ?? DEFAULT_DRIVER,
    lasts: (store.args.lasts as StoreLifetime | undefined) ?? UNSAID.lasts,
  };
}

/** A dimension's `FOR` globs. */
export function dimensionGlobs(dimension: ApBlockData): string[] {
  return (dimension.args.for as string[] | undefined) ?? [];
}

/** The store a dimension's `STORE` names. */
export function dimensionStore(dimension: ApBlockData): ApRef | null {
  return (dimension.args.store as ApRef | undefined) ?? null;
}

/** A dimension's `EACH` text — empty when it names a template. */
export function dimensionEach(dimension: ApBlockData): string {
  return (dimension.args.each as string | undefined) ?? UNSAID.each;
}

/** The template a dimension's `EACH` names. */
export function dimensionEachRef(dimension: ApBlockData): ApRef | null {
  return (dimension.args.eachRef as ApRef | undefined) ?? null;
}

/** Who sees a variable: the declaring agent alone, or every agent of the session. */
export function variableScope(variable: ApBlockData): VarScope {
  return (variable.args.scope as VarScope | undefined) ?? UNSAID.scope;
}

/** The template that types a variable. */
export function variableType(variable: ApBlockData): ApRef | null {
  return (variable.args.type as ApRef | undefined) ?? null;
}

/** A plugin block's lines, as a record of its plugin's template. */
export function pluginFields(block: ApBlockData): Record<string, unknown> {
  return (block.args.fields as Record<string, unknown> | undefined) ?? {};
}
