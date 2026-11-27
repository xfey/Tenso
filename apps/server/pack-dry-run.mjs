#!/usr/bin/env node
import {
  assertCliPackageFiles,
  assertNoPackageRedactionFixtures,
  collectPackFiles,
  createCliPackageStaging,
  runNpmPack,
  summarizePack,
} from "./cli-package.mjs";

const staging = createCliPackageStaging();

try {
  const pack = runNpmPack({
    cwd: staging.root,
    dryRun: true,
  });
  const files = collectPackFiles(pack);
  assertCliPackageFiles(files);
  const summary = summarizePack(pack, files);
  assertNoPackageRedactionFixtures(JSON.stringify(summary), "pack dry-run summary");

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  staging.cleanup();
}
