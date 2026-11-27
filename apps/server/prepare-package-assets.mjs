#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = dirname(fileURLToPath(import.meta.url));
const webDistRoot = join(serverRoot, "..", "web", "dist");
const packagedWebRoot = join(serverRoot, "web");

if (!existsSync(join(webDistRoot, "index.html"))) {
  throw new Error(
    `Web dist is missing at ${webDistRoot}. Run the Web build before preparing the CLI package.`,
  );
}

rmSync(packagedWebRoot, { recursive: true, force: true });
mkdirSync(packagedWebRoot, { recursive: true });
cpSync(webDistRoot, packagedWebRoot, { recursive: true });
