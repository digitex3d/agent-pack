// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The services of the apx, by kind — the one table the engine dispatches
 * through and the help lists. A served kind is an entry here.
 */
import { storeService } from './store.js';
import { dimensionService } from './dimension.js';
import { delegateService } from './delegate.js';
import { pluginService } from './plugin.js';
import type { ApxService } from '../service.js';
import type { CompiledDocument } from '../compiled.js';

export const APX_SERVICES: readonly ApxService[] = [storeService, dimensionService, delegateService];

/** The services an agent's apx answers with: the builtin ones, then one per plugin whose blocks it holds. */
export function servicesOf(compiled: CompiledDocument): ApxService[] {
  const plugins = Object.values(compiled.meta.plugins ?? {});
  return [...APX_SERVICES, ...plugins.map(pluginService)];
}

export function serviceOf(kind: string, compiled: CompiledDocument): ApxService | null {
  const services = servicesOf(compiled);
  return services.find(service => service.kind === kind) ?? null;
}
