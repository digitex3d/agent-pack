// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The lookups of a document's blocks — by kind, by id, a template by name and
 * its checked slots — written once, over any block that has a kind, a name and
 * an id: the compiler's classes (src/apdoc/document.ts) and the compiled JSON
 * the apx reads (src/apx/compiled.ts) both find their blocks here. It imports
 * neither of them.
 */

/** A block as the lookups find it. */
export interface Findable {
  kind: string;
  name: string;
  id: string;
}

/** The block kinds the code tells apart, each by its name — a template's blocks are what nested `<template>` slots resolve to. */
export const BLOCK_KIND = {
  agent: 'agent', team: 'team', main: 'main', flow: 'flow', template: 'template', policy: 'policy', procedure: 'procedure',
  store: 'store', dimension: 'dimension', domain: 'domain', variable: 'var',
} as const;

/** The blocks of one kind, in their order. */
export function ofKind<Block extends Findable>(blocks: readonly Block[], kind: string): Block[] {
  return blocks.filter(block => block.kind === kind);
}

/** The block with this id — or null. */
export function withId<Block extends Findable>(blocks: readonly Block[], id: string): Block | null {
  return blocks.find(block => block.id === id) ?? null;
}

/** A template, by name — or null. */
export function templateNamed<Block extends Findable>(blocks: readonly Block[], name: string): Block | null {
  const templates = ofKind(blocks, BLOCK_KIND.template);
  return templates.find(block => block.name === name) ?? null;
}

/** The checked slots of a block a reference reached — null when it is no template, or a template without slots. */
export function templateSpecs<Block extends Findable, Specs>(target: Block | null, specsOf: (template: Block) => Specs | null): Specs | null {
  return target?.kind === BLOCK_KIND.template ? specsOf(target) : null;
}

/** The templates by name, their slots checked — how nested `<template>` slots resolve. */
export function templateResolver<Block extends Findable, Specs>(blocks: readonly Block[], specsOf: (template: Block) => Specs | null): (name: string) => Specs | null {
  return name => {
    const template = templateNamed(blocks, name);
    return template ? specsOf(template) : null;
  };
}
