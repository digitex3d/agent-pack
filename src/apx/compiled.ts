// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The compiled document as the engine reads its data — the `.ap.json` itself
 * (docs/reference/structured-format.md), the one contract between the compiler
 * and the engine. Every function reads the JSON alone: no document class, no
 * compiler code, no rule of its own. The compiler writes every arg of every
 * block, a default value too, and what it works out for the apx — a
 * template's checked slots, the agent's stores, each dimension's defhash — so
 * a value is read as it is. Text and logic — a block's views, its perimeter —
 * are still the classes' (src/apdoc).
 */
import type { ApBlockData, ApDerivedMeta, ApDocumentMeta, ApRef, ApShape, ApSlot } from '../apdoc/types.js';
import type { VarScope } from '../vars.js';
import type { StoreLifetime } from '../storeDrivers/types.js';
import type { SlotResolver, SlotSpec } from '../shapeSchema.js';
import type { StoreSpec } from './stores.js';
import { ofKind, templateNamed as namedTemplate, templateResolver, templateSpecs, withId } from '../blockLookup.js';

/** A compiled document: its meta — with what the compiler works out for the apx — and its blocks, by address, the root first. */
export interface CompiledDocument {
  meta: ApDocumentMeta & ApDerivedMeta;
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
  return ofKind(allBlocks(document), kind);
}

/** The block with this id, when the document holds it. */
export function blockWithId(document: CompiledDocument, id: string): ApBlockData | null {
  return withId(allBlocks(document), id);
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
  return namedTemplate(allBlocks(document), name);
}

/** The checked slots of the template a reference points at — null when it is no template of the document, or one without slots. */
export function slotsOf(document: CompiledDocument, reference: ApRef): SlotSpec[] | null {
  return templateSpecs(resolveRef(document, reference), templateSlotSpecs);
}

/** The document's templates by name, their slots checked — how nested `<template>` slots resolve. */
export function slotResolver(document: CompiledDocument): SlotResolver {
  return templateResolver(allBlocks(document), templateSlotSpecs);
}

/** The stores the agent itself works in, as the compiler listed them. */
export function agentStores(document: CompiledDocument): ApBlockData[] {
  return document.meta.agentStores.map(address => document.blocks[address]);
}

/** A dimension's defhash, as the compiler worked it out — the name of its cache. */
export function defhashOf(document: CompiledDocument, dimension: ApBlockData): string {
  return document.meta.defhashes[dimension.id];
}

// ------------------------------------------------------------------ args

/** A block's `AS` binding — a rule block's, a role's, a store's, a template's, an agent's. */
export function shapeOf(block: ApBlockData): ApShape | null {
  return block.args.shape as ApShape | null;
}

/** A block's `LENS-IN` binding — an agent's, a rule block's. */
export function lensInOf(block: ApBlockData): ApShape | null {
  return block.args.lensIn as ApShape | null;
}

/** An agent's `LENS-OUT` binding. */
export function lensOutOf(agent: ApBlockData): ApShape | null {
  return agent.args.lensOut as ApShape | null;
}

/** The roles an agent binds, in order. */
export function rolesOf(agent: ApBlockData): ApRef[] {
  return agent.args.roles as ApRef[];
}

/** An agent's mandate. */
export function mandateOf(agent: ApBlockData): string | null {
  return agent.args.mandate as string | null;
}

/** The team an agent is a member of. */
export function teamOf(agent: ApBlockData): ApRef | null {
  return agent.args.team as ApRef | null;
}

/** The agents a unit holds — a team's members, the main's. */
export function membersOf(unit: ApBlockData): ApRef[] {
  return unit.args.members as ApRef[];
}

/** The teams the main holds. */
export function teamsOf(main: ApBlockData): ApRef[] {
  return main.args.teams as ApRef[];
}

/** A team's shared text. */
export function sharedOf(team: ApBlockData): string | null {
  return team.args.shared as string | null;
}

/** A template's slots — null for a scalar or a prose template. */
export function templateSlots(template: ApBlockData): ApSlot[] | null {
  return template.args.slots as ApSlot[] | null;
}

/** A template's slots as the validator checks them — null for a scalar or a prose template. */
export function templateSlotSpecs(template: ApBlockData): SlotSpec[] | null {
  return template.args.slotSpecs as SlotSpec[] | null;
}

/** A store's slots. */
export function storeSlots(store: ApBlockData): ApSlot[] {
  return store.args.slots as ApSlot[];
}

/** A store's slots as the validator checks them. */
export function storeSlotSpecs(store: ApBlockData): SlotSpec[] {
  return store.args.slotSpecs as SlotSpec[];
}

/** A store as the store API opens it (src/apx/stores.ts) — its args under their own names. */
export function storeSpecOf(store: ApBlockData): StoreSpec {
  return {
    id: store.id,
    name: store.name,
    about: store.about,
    slots: storeSlots(store),
    slotSpecs: storeSlotSpecs(store),
    key: store.args.key as string | null,
    driver: store.args.driver as string,
    lasts: store.args.lasts as StoreLifetime,
  };
}

/** A dimension's `FOR` globs. */
export function dimensionGlobs(dimension: ApBlockData): string[] {
  return dimension.args.for as string[];
}

/** The store a dimension's `STORE` names. */
export function dimensionStore(dimension: ApBlockData): ApRef | null {
  return dimension.args.store as ApRef | null;
}

/** A dimension's `EACH` text — empty when it names a template. */
export function dimensionEach(dimension: ApBlockData): string {
  return dimension.args.each as string;
}

/** Who sees a variable: the declaring agent alone, or every agent of the session. */
export function variableScope(variable: ApBlockData): VarScope {
  return variable.args.scope as VarScope;
}

/** The template that types a variable. */
export function variableType(variable: ApBlockData): ApRef | null {
  return variable.args.type as ApRef | null;
}

/** A plugin block's lines, as a record of its plugin's template. */
export function pluginFields(block: ApBlockData): Record<string, unknown> {
  return block.args.fields as Record<string, unknown>;
}
