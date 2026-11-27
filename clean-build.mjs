#!/usr/bin/env node
import { rmSync } from "node:fs";

const buildOutputPaths = [
  "apps/server/dist",
  "apps/server/web",
  "apps/web/dist",
  "packages/artifact-inspector/dist",
  "packages/api-client/dist",
  "packages/relay-client/dist",
  "packages/shared/dist",
  "packages/ui/dist",
];

for (const path of buildOutputPaths) {
  rmSync(path, { recursive: true, force: true });
}
