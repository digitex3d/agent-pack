// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The templates of a compiled document as the validator reads them: its slots
 * read from the JSON (src/apx/compiled.ts), turned into specs by the one
 * converter (src/shapeSchema.ts) — kept apart from the reader, which imports
 * no compiler code.
 */
import type { ApRef } from '../apdoc/types.js';
import { slotSpecsOf, type SlotResolver, type SlotSpec } from '../shapeSchema.js';
import { referencedSlots, templateNamed, templateSlots, type CompiledDocument } from './compiled.js';

/** The slots of the template a reference points at — null when it is no template of the document. */
export function slotsOf(document: CompiledDocument, reference: ApRef): SlotSpec[] | null {
  const slots = referencedSlots(document, reference);
  return slots ? slotSpecsOf(slots) : null;
}

/** The document's templates by name — how nested `<template>` slots resolve. */
export function slotResolver(document: CompiledDocument): SlotResolver {
  return name => {
    const template = templateNamed(document, name);
    const slots = template ? templateSlots(template) : null;
    return slots ? slotSpecsOf(slots) : null;
  };
}
