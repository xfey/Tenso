import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type PackageJson = {
  name?: unknown;
  version?: unknown;
};

export type CliPackageIdentity = {
  name: string;
  version: string;
  root: string;
};

export function readCliPackageIdentity(): CliPackageIdentity {
  const packageUrl = new URL("../../../package.json", import.meta.url);
  const parsed = JSON.parse(readFileSync(packageUrl, "utf8")) as PackageJson;
  return {
    name: typeof parsed.name === "string" ? parsed.name : "unknown",
    version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
    root: resolve(dirname(fileURLToPath(packageUrl))),
  };
}

export function readCliVersion(): string {
  return readCliPackageIdentity().version;
}
