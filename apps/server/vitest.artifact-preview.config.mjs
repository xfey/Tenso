import { defineConfig } from "vitest/config";

import { artifactPreviewTestFiles } from "./vitest-suite-files.mjs";

export default defineConfig({
  test: {
    include: artifactPreviewTestFiles,
    maxWorkers: 2,
  },
});
