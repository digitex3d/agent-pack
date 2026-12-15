// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['runner/**/*.spec.ts'],
    testTimeout: 30_000,
    // A case with no expected.txt fails: only `npm run spec -- -u` writes one.
    update: 'none',
  },
});
