import { defineConfig } from "vitest/config";

import { serverIntegrationTestFiles } from "./vitest-suite-files.mjs";

export default defineConfig({
  test: {
    include: serverIntegrationTestFiles,
    // Integration cases run real Git, SQLite and subprocess operations.
    testTimeout: 30_000,
    maxWorkers: 2,
  },
});
