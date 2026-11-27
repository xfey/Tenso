import { configDefaults, defineConfig } from "vitest/config";

import { serverIntegrationTestFiles } from "./vitest-suite-files.mjs";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ...serverIntegrationTestFiles],
    maxWorkers: 2,
  },
});
