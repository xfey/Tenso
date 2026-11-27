#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const CLI_PACKAGE_NAME = "@xfey/tenso";

const serverRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(serverRoot, "..", "..");
const rootManifestPath = join(repoRoot, "package.json");
const serverManifestPath = join(serverRoot, "package.json");
const internalPackages = [
  {
    name: "@tutti/shared",
    root: join(repoRoot, "packages", "shared"),
  },
  {
    name: "@tutti/relay-client",
    root: join(repoRoot, "packages", "relay-client"),
  },
];
const packageRedactionFixtureFragments = [
  "sk-proj-example-secret",
  "example-token",
  "example-session",
  "example-join-token",
  "example-host-token",
  "example-host-secret",
  "/Users/example",
  "OPENAI_API_KEY=example",
  ".tutti/auth.json",
  ".tutti/credentials",
  ".tutti/projects",
  "credential_ref",
  "host_registration_secret",
  "host_connection_token",
];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function copyDirectoryFiltered(source, destination, shouldCopy) {
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name);
    const destinationPath = join(destination, entry.name);
    const relativePath = relative(source, sourcePath);

    if (!shouldCopy(relativePath, entry)) {
      continue;
    }

    if (entry.isDirectory()) {
      copyDirectoryFiltered(sourcePath, destinationPath, (childPath, childEntry) =>
        shouldCopy(join(entry.name, childPath), childEntry),
      );
      continue;
    }

    cpSync(sourcePath, destinationPath);
  }
}

function copyReleaseDirectory(source, destination) {
  if (!existsSync(source)) {
    throw new Error(`Release source is missing: ${source}`);
  }

  copyDirectoryFiltered(source, destination, (path, entry) => {
    if (entry.isDirectory()) {
      return path !== "node_modules";
    }

    return !path.endsWith(".map");
  });
}

function requireFile(path) {
  if (!existsSync(path)) {
    throw new Error(`Required package input is missing: ${path}`);
  }
}

function patchExportTarget(value, key) {
  if (typeof value !== "string") {
    return value;
  }

  const distTarget = value.replace("./src/", "./dist/");
  if (key === "types") {
    return distTarget.replace(/\.ts$/u, ".d.ts");
  }

  return distTarget.replace(/\.ts$/u, ".js");
}

function patchExports(value, key) {
  if (typeof value === "string") {
    return patchExportTarget(value, key);
  }

  if (Array.isArray(value)) {
    return value.map((entry) => patchExports(entry, key));
  }

  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        patchExports(entryValue, entryKey),
      ]),
    );
  }

  return value;
}

function patchBinTargets(value) {
  if (typeof value === "string") {
    return value.replace(/^\.\//u, "");
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        typeof entryValue === "string" ? entryValue.replace(/^\.\//u, "") : entryValue,
      ]),
    );
  }

  return value;
}

function collectCliDependencies() {
  const serverManifest = readJson(serverManifestPath);
  const dependencies = { ...(serverManifest.dependencies ?? {}) };

  for (const internalPackage of internalPackages) {
    const manifest = readJson(join(internalPackage.root, "package.json"));
    dependencies[internalPackage.name] = manifest.version;
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      if (!name.startsWith("@tutti/")) {
        dependencies[name] = version;
      }
    }
  }

  return Object.fromEntries(
    Object.entries(dependencies).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function collectBundledExternalDependencies() {
  const dependencies = new Set();

  for (const internalPackage of internalPackages) {
    const manifest = readJson(join(internalPackage.root, "package.json"));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (!name.startsWith("@tutti/")) {
        dependencies.add(name);
      }
    }
  }

  return [...dependencies].sort((left, right) => left.localeCompare(right));
}

function packagePath(root, name) {
  return join(root, "node_modules", ...name.split("/"));
}

function writeInternalPackage(stagingRoot, internalPackage) {
  const manifest = readJson(join(internalPackage.root, "package.json"));
  const packageRoot = packagePath(stagingRoot, internalPackage.name);
  const distRoot = join(internalPackage.root, "dist");
  requireFile(join(distRoot, "index.js"));

  mkdirSync(packageRoot, { recursive: true });
  copyReleaseDirectory(distRoot, join(packageRoot, "dist"));
  cpSync(join(repoRoot, "LICENSE"), join(packageRoot, "LICENSE"));
  cpSync(join(repoRoot, "NOTICE"), join(packageRoot, "NOTICE"));
  writeJson(join(packageRoot, "package.json"), {
    name: manifest.name,
    version: manifest.version,
    license: "Apache-2.0",
    type: manifest.type,
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    exports: patchExports(manifest.exports),
    dependencies: manifest.dependencies ?? {},
  });
}

function writeBundledExternalPackage(stagingRoot, packageName) {
  const sourceRoot = packagePath(repoRoot, packageName);
  const packageRoot = packagePath(stagingRoot, packageName);

  requireFile(join(sourceRoot, "package.json"));
  copyReleaseDirectory(sourceRoot, packageRoot);
}

function writeCliPackageManifest(stagingRoot) {
  const rootManifest = readJson(rootManifestPath);
  const serverManifest = readJson(serverManifestPath);
  const bundledExternalDependencies = collectBundledExternalDependencies();

  writeJson(join(stagingRoot, "package.json"), {
    name: CLI_PACKAGE_NAME,
    version: serverManifest.version,
    license: "Apache-2.0",
    type: "module",
    main: serverManifest.main,
    types: serverManifest.types,
    bin: patchBinTargets(serverManifest.bin),
    exports: serverManifest.exports,
    files: [
      "dist",
      "migrations",
      "prompts",
      "desktop-assets",
      "web",
      "README.md",
      "LICENSE",
      "NOTICE",
      "THIRD-PARTY-NOTICES.md",
      "third-party",
    ],
    engines: rootManifest.engines,
    dependencies: collectCliDependencies(),
    bundledDependencies: [
      ...internalPackages.map((internalPackage) => internalPackage.name),
      ...bundledExternalDependencies,
    ],
  });
}

export function createCliPackageStaging() {
  requireFile(join(serverRoot, "dist", "server-shell", "cli", "cli.js"));
  requireFile(join(serverRoot, "web", "index.html"));
  requireFile(join(serverRoot, "desktop-assets", "macos-handler.applescript"));
  requireFile(join(serverRoot, "desktop-assets", "Tenso-app.png"));
  requireFile(join(serverRoot, "desktop-assets", "Tenso.icns"));

  const stagingRoot = mkdtempSync(join(tmpdir(), "tutti-cli-package-"));
  try {
    copyReleaseDirectory(join(serverRoot, "dist"), join(stagingRoot, "dist"));
    copyReleaseDirectory(join(serverRoot, "migrations"), join(stagingRoot, "migrations"));
    copyReleaseDirectory(join(serverRoot, "prompts"), join(stagingRoot, "prompts"));
    copyReleaseDirectory(join(serverRoot, "desktop-assets"), join(stagingRoot, "desktop-assets"));
    copyReleaseDirectory(join(serverRoot, "web"), join(stagingRoot, "web"));
    cpSync(join(serverRoot, "README.md"), join(stagingRoot, "README.md"));
    for (const name of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
      cpSync(join(repoRoot, name), join(stagingRoot, name));
    }
    copyReleaseDirectory(join(repoRoot, "third-party"), join(stagingRoot, "third-party"));
    for (const internalPackage of internalPackages) {
      writeInternalPackage(stagingRoot, internalPackage);
    }
    for (const packageName of collectBundledExternalDependencies()) {
      writeBundledExternalPackage(stagingRoot, packageName);
    }
    writeCliPackageManifest(stagingRoot);
  } catch (error) {
    rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }

  return {
    root: stagingRoot,
    cleanup() {
      rmSync(stagingRoot, { recursive: true, force: true });
    },
  };
}

export function runNpmPack(options) {
  const args = ["pack", "--json"];
  if (options.dryRun) {
    args.push("--dry-run");
  }
  if (options.packDestination !== undefined) {
    args.push("--pack-destination", options.packDestination);
  }

  const result = spawnSync("npm", args, {
    cwd: options.cwd,
    encoding: "utf8",
    shell: false,
  });

  if (result.status !== 0) {
    const message = redactForPackageLog(result.stderr || result.stdout || "npm pack failed");
    throw new Error(message);
  }

  return parseNpmPackOutput(result.stdout);
}

export function parseNpmPackOutput(stdout) {
  const packs = JSON.parse(stdout);
  const pack = Array.isArray(packs) ? packs[0] : undefined;
  if (pack === undefined || !Array.isArray(pack.files)) {
    throw new Error("Unexpected npm pack output");
  }

  return pack;
}

export function collectPackFiles(pack) {
  return new Set(
    pack.files
      .map((entry) => (typeof entry?.path === "string" ? entry.path : undefined))
      .filter((path) => path !== undefined),
  );
}

export function assertCliPackageFiles(files) {
  for (const path of [
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-NOTICES.md",
    "third-party/Manrope-OFL.txt",
    "third-party/Newsreader-OFL.txt",
    "third-party/Anthropic-skills-LICENSE.txt",
    "third-party/GitHub-skills-LICENSE.txt",
    "node_modules/@tutti/shared/LICENSE",
    "node_modules/@tutti/relay-client/LICENSE",
  ]) {
    requirePackedFile(files, path);
  }
  requirePackedFile(files, "dist/server-shell/cli/cli.js");
  requirePackedFile(files, "dist/server-shell/local-console/package-update-worker.js");
  requirePackedFile(files, "dist/server-shell/local-console/package-update-completion.js");
  requirePackedFile(files, "dist/server-shell/local-console/package-update-process.js");
  requirePackedFile(files, "desktop-assets/README.md");
  requirePackedFile(files, "desktop-assets/macos-handler.applescript");
  requirePackedFile(files, "desktop-assets/Tenso-app.png");
  requirePackedFile(files, "desktop-assets/Tenso.icns");
  requirePackedFile(files, "web/index.html");
  requirePackedFile(files, "node_modules/@tutti/shared/dist/index.js");
  requirePackedFile(files, "node_modules/@tutti/relay-client/dist/index.js");
  requirePackedFile(files, "node_modules/@sinclair/typebox/package.json");
  requirePackedFile(files, "node_modules/ulid/package.json");
  requirePackedFile(files, "node_modules/ws/package.json");
  requireSomePackedFile(files, "migrations/", ".sql");
  requireSomePackedFile(files, "prompts/", ".md");

  rejectPackedPattern(files, /^src\//u, "source file");
  rejectPackedPattern(files, /(^|\/)src\//u, "source directory");
  rejectPackedPattern(files, /^test-results\//u, "test artifact");
  rejectPackedPattern(files, /^playwright-report\//u, "Playwright artifact");
  rejectPackedPattern(files, /^coverage\//u, "coverage artifact");
  rejectPackedPattern(files, /^\.tutti-dev\//u, "local runtime artifact");
  rejectPackedPattern(files, /(^|\/)\.env($|\.)/u, "environment secret file");
  rejectPackedPattern(files, /\.(sqlite|sqlite3|db|log)$/u, "local state file");
  rejectPackedPattern(files, /\.map$/u, "source map");

  for (const path of files) {
    assertNoPackageRedactionFixtures(path, "package file path");
  }
}

export function summarizePack(pack, files) {
  return {
    name: pack.name,
    version: pack.version,
    filename: basename(pack.filename ?? ""),
    file_count: files.size,
    bundled_internal_dependencies: internalPackages.map((internalPackage) => internalPackage.name),
    bundled_external_dependencies: collectBundledExternalDependencies(),
    required_files_checked: true,
    forbidden_files_checked: true,
  };
}

export function redactForPackageLog(value) {
  return String(value)
    .replaceAll(process.cwd(), "[REDACTED:local_path]")
    .replaceAll(serverRoot, "[REDACTED:local_path]")
    .replaceAll(repoRoot, "[REDACTED:local_path]")
    .replaceAll(tmpdir(), "[REDACTED:local_path]")
    .replace(
      /(?:\/Users\/|\/home\/|\/private\/var\/folders\/|\/var\/folders\/)[^\s"'`]*/gu,
      "[REDACTED:local_path]",
    )
    .replace(/sk-[A-Za-z0-9_-]+/gu, "[REDACTED:provider_api_key]")
    .replace(
      /\bAuthorization:\s*Bearer\s+[^\s,;"'`]+/giu,
      "Authorization: Bearer [REDACTED:bearer_token]",
    )
    .replace(/\bCookie:\s*[^\n\r]+/giu, "Cookie: [REDACTED:cookie]")
    .replace(/https?:\/\/[^\s"'`]+\/join\/[A-Za-z0-9._-]+/gu, "[REDACTED:join_token]")
    .replace(/host_connection_token=[A-Za-z0-9._-]+/gu, "[REDACTED:host_secret]")
    .replace(/host_registration_secret=[A-Za-z0-9._-]+/gu, "[REDACTED:host_secret]");
}

export function assertNoPackageRedactionFixtures(value, label) {
  const serialized = String(value);
  for (const fixture of packageRedactionFixtureFragments) {
    if (serialized.includes(fixture)) {
      throw new Error(`${label} contains redaction fixture fragment: ${fixture}`);
    }
  }
}

function requirePackedFile(files, path) {
  if (!files.has(path)) {
    throw new Error(`Packed CLI is missing required file: ${path}`);
  }
}

function requireSomePackedFile(files, prefix, suffix) {
  for (const path of files) {
    if (path.startsWith(prefix) && path.endsWith(suffix)) {
      return;
    }
  }

  throw new Error(`Packed CLI is missing a file matching ${prefix}*${suffix}`);
}

function rejectPackedPattern(files, pattern, reason) {
  for (const path of files) {
    if (pattern.test(path)) {
      throw new Error(`Packed CLI includes forbidden ${reason}: ${path}`);
    }
  }
}
