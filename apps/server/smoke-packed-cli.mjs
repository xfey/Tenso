#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  assertCliPackageFiles,
  assertNoPackageRedactionFixtures,
  CLI_PACKAGE_NAME,
  collectPackFiles,
  createCliPackageStaging,
  redactForPackageLog,
  runNpmPack,
  summarizePack,
} from "./cli-package.mjs";

// Release automation may retain exactly the tested artifact, never a regenerated tarball.
const artifactDirectory = process.env.TUTTI_PACKED_CLI_ARTIFACT_DIR;
if (
  artifactDirectory !== undefined &&
  (!isAbsolute(artifactDirectory) || !statSync(artifactDirectory).isDirectory())
) {
  throw new Error("Artifact directory must be an existing absolute directory");
}
const staging = createCliPackageStaging();
const smokeRoot = mkdtempSync(join(tmpdir(), "tutti-packed-cli-smoke-"));

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    shell: false,
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_fund: "false",
      ...(options.env ?? {}),
    },
  });

  if (result.status !== 0) {
    throw new Error(
      redactForPackageLog(
        [`Command failed: ${command} ${args.join(" ")}`, result.stdout.trim(), result.stderr.trim()]
          .filter(Boolean)
          .join("\n"),
      ),
    );
  }

  return {
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function requireInstalledFile(path) {
  if (!existsSync(path)) {
    throw new Error(`Packed CLI install is missing required file: ${path}`);
  }
}

function packageRootForName(installRoot, packageName) {
  return join(installRoot, "node_modules", ...packageName.split("/"));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function previousPatchVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match === null || Number(match[3]) < 1) {
    throw new Error("Packed package version cannot produce a prior update fixture");
  }
  return `${match[1]}.${match[2]}.${Number(match[3]) - 1}`;
}

function wait(milliseconds) {
  return new Promise((resolveWait) => setTimeout(resolveWait, milliseconds));
}

async function waitForValue(read, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await wait(100);
  }
  throw new Error("Packed package update smoke timed out");
}

function readConsoleEndpoint(tuttiHome) {
  const path = join(tuttiHome, "runtime", "local-console.json");
  try {
    const value = readJson(path);
    return value?.schema_version === 2 ? value : undefined;
  } catch {
    return undefined;
  }
}

async function readyConsoleEndpoint(tuttiHome, expectedVersion, previousPid) {
  return await waitForValue(async () => {
    const endpoint = readConsoleEndpoint(tuttiHome);
    if (
      endpoint === undefined ||
      endpoint.version !== expectedVersion ||
      (previousPid !== undefined && endpoint.pid === previousPid)
    ) {
      return undefined;
    }
    try {
      const response = await fetch(`${endpoint.base_url}/local-console/v1/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      return response.ok ? endpoint : undefined;
    } catch {
      return undefined;
    }
  }, 2 * 60_000);
}

async function createConsoleSession(endpoint, cwd) {
  const origin = endpoint.base_url;
  const accessResponse = await fetch(`${origin}/local-console/v1/access-tokens`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${endpoint.control_token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ source: "terminal", current_directory: cwd, environment: {} }),
  });
  if (!accessResponse.ok) {
    throw new Error("Packed Console did not issue browser access");
  }
  const access = await accessResponse.json();
  const sessionResponse = await fetch(`${origin}/local-console/v1/session`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ access_token: access.access_token }),
  });
  if (!sessionResponse.ok) {
    throw new Error("Packed Console did not exchange browser access");
  }
  const session = await sessionResponse.json();
  const cookie = sessionResponse.headers.get("set-cookie")?.split(";", 1)[0];
  if (cookie === undefined) {
    throw new Error("Packed Console session did not set its private cookie");
  }
  return {
    read: {
      cookie,
      "x-local-console-context": session.context_token,
    },
    mutation: {
      cookie,
      origin,
      "x-local-console-context": session.context_token,
      "x-local-console-csrf": session.csrf_token,
    },
  };
}

async function completeConsoleAccountGate(endpoint, session) {
  const origin = endpoint.base_url;
  const continuationResponse = await fetch(`${origin}/local-console/v1/account-continuations`, {
    method: "POST",
    headers: session.mutation,
  });
  if (!continuationResponse.ok) {
    throw new Error("Packed Console did not issue an account continuation");
  }
  const continuation = await continuationResponse.json();
  const sessionResponse = await fetch(`${origin}/local-console/v1/session`, {
    method: "POST",
    headers: {
      cookie: session.read.cookie,
      origin,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      access_token: continuation.access_token,
      account_display_name: "Packed CLI smoke",
    }),
  });
  if (!sessionResponse.ok) {
    throw new Error("Packed Console did not complete its account gate");
  }
  const accountReadySession = await sessionResponse.json();
  return {
    read: {
      cookie: session.read.cookie,
      "x-local-console-context": accountReadySession.context_token,
    },
    mutation: {
      cookie: session.read.cookie,
      origin,
      "x-local-console-context": accountReadySession.context_token,
      "x-local-console-csrf": accountReadySession.csrf_token,
    },
  };
}

async function shutdownConsole(endpoint) {
  try {
    await fetch(`${endpoint.base_url}/local-console/v1/control/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${endpoint.control_token}` },
      signal: AbortSignal.timeout(2_000),
    });
  } catch {
    // The endpoint may close immediately after accepting shutdown.
  }
}

async function runPackedPackageUpdateSmoke(options) {
  const sourceVersion = previousPatchVersion(options.targetVersion);
  const updateRoot = join(options.smokeRoot, "package-update");
  const sourceStaging = join(updateRoot, "source-staging");
  const targetStaging = join(updateRoot, "target-staging");
  const sourcePackRoot = join(updateRoot, "source-pack");
  const targetPackRoot = join(updateRoot, "target-pack");
  const globalPrefix = join(updateRoot, "global");
  const userHome = join(updateRoot, "home");
  const tuttiHome = join(userHome, ".tutti");
  mkdirSync(sourcePackRoot, { recursive: true });
  mkdirSync(targetPackRoot, { recursive: true });
  mkdirSync(globalPrefix, { recursive: true });
  mkdirSync(userHome, { recursive: true });

  cpSync(options.stagingRoot, targetStaging, { recursive: true });
  const targetBrowserOpen = join(
    targetStaging,
    "dist",
    "server-shell",
    "local-console",
    "browser-open.js",
  );
  writeFileSync(
    targetBrowserOpen,
    "export function openLocalConsoleBrowser() { return false; }\n",
    "utf8",
  );
  cpSync(targetStaging, sourceStaging, { recursive: true });
  const sourceManifest = readJson(join(sourceStaging, "package.json"));
  sourceManifest.version = sourceVersion;
  writeJson(join(sourceStaging, "package.json"), sourceManifest);

  runNpmPack({ cwd: sourceStaging, packDestination: sourcePackRoot });
  runNpmPack({ cwd: targetStaging, packDestination: targetPackRoot });
  const sourceTarballName = readdirSync(sourcePackRoot).find((entry) => entry.endsWith(".tgz"));
  const targetTarballName = readdirSync(targetPackRoot).find((entry) => entry.endsWith(".tgz"));
  if (sourceTarballName === undefined || targetTarballName === undefined) {
    throw new Error("Packed package update fixtures are missing tarballs");
  }
  const sourceTarball = join(sourcePackRoot, sourceTarballName);
  const targetTarball = join(targetPackRoot, targetTarballName);

  runCommand(
    "npm",
    ["install", "--global", "--prefix", globalPrefix, "--no-audit", "--fund=false", sourceTarball],
    { cwd: updateRoot },
  );
  const npmEntrypoint = process.env.npm_execpath;
  if (npmEntrypoint === undefined || !existsSync(npmEntrypoint)) {
    throw new Error("Packed package update smoke cannot locate the invoking npm CLI");
  }
  const npmWrapper = join(globalPrefix, "bin", "npm");
  const globalNodeModules = join(globalPrefix, "lib", "node_modules");
  writeFileSync(
    npmWrapper,
    `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args.join(" ") === "root --global") {
  process.stdout.write(${JSON.stringify(`${globalNodeModules}\n`)});
  process.exit(0);
}
if (args.join(" ") === "--version") {
  process.stdout.write("11.8.0\\n");
  process.exit(0);
}
if (args.join(" ") === "view @xfey/tenso dist-tags.latest --json") {
  process.stdout.write(${JSON.stringify(`${JSON.stringify(options.targetVersion)}\n`)});
  process.exit(0);
}
if (args.join(" ") === ${JSON.stringify(`install --global @xfey/tenso@${options.targetVersion} --no-audit --no-fund`)}) {
  const result = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(npmEntrypoint)}, "install", "--global", "--prefix", ${JSON.stringify(globalPrefix)}, "--no-audit", "--fund=false", ${JSON.stringify(targetTarball)}], { encoding: "utf8", env: process.env, shell: false });
  process.stdout.write(result.stdout || "");
  process.stderr.write(result.stderr || "");
  process.exit(result.status ?? 1);
}
process.stderr.write("Unsupported isolated npm command\\n");
process.exit(2);
`,
    { encoding: "utf8", mode: 0o755 },
  );
  chmodSync(npmWrapper, 0o755);

  const binPath = join(globalPrefix, "bin", "tenso");
  const environment = {
    ...process.env,
    HOME: userHome,
    PATH: `${join(globalPrefix, "bin")}:${process.env.PATH ?? ""}`,
  };
  delete environment.TUTTI_HOME;
  let sourceConsole;
  let latestEndpoint;
  try {
    sourceConsole = spawn(binPath, ["internal", "console-run"], {
      cwd: updateRoot,
      env: environment,
      shell: false,
      stdio: "ignore",
    });
    const sourceEndpoint = await readyConsoleEndpoint(tuttiHome, sourceVersion);
    const sourceSession = await createConsoleSession(sourceEndpoint, updateRoot);
    const updateStatusResponse = await fetch(
      `${sourceEndpoint.base_url}/local-console/v1/package-update?refresh=true`,
      { headers: sourceSession.read },
    );
    const updateStatus = await updateStatusResponse.json();
    if (!updateStatusResponse.ok || updateStatus.status !== "ready" || !updateStatus.can_update) {
      throw new Error("Packed Console did not expose a ready package update");
    }
    const startResponse = await fetch(
      `${sourceEndpoint.base_url}/local-console/v1/package-update`,
      { method: "POST", headers: sourceSession.mutation },
    );
    if (startResponse.status !== 202) {
      throw new Error("Packed Console did not accept its package update");
    }

    latestEndpoint = await readyConsoleEndpoint(
      tuttiHome,
      options.targetVersion,
      sourceEndpoint.pid,
    );
    const targetInitialSession = await createConsoleSession(latestEndpoint, updateRoot);
    const gatedBootstrapResponse = await fetch(
      `${latestEndpoint.base_url}/local-console/v1/bootstrap`,
      { headers: targetInitialSession.read },
    );
    const gatedBootstrap = await gatedBootstrapResponse.json();
    if (
      !gatedBootstrapResponse.ok ||
      gatedBootstrap.account_gate?.status !== "required" ||
      gatedBootstrap.package_update_completion !== undefined
    ) {
      throw new Error("Packed Console consumed update completion before its account gate");
    }
    const targetSession = await completeConsoleAccountGate(latestEndpoint, targetInitialSession);
    const bootstrapResponse = await fetch(`${latestEndpoint.base_url}/local-console/v1/bootstrap`, {
      headers: targetSession.read,
    });
    const bootstrap = await bootstrapResponse.json();
    if (
      !bootstrapResponse.ok ||
      bootstrap.package_update_completion?.target_version !== options.targetVersion ||
      bootstrap.package_update_completion?.source_version !== sourceVersion ||
      bootstrap.package_update_completion?.restart_failure_count !== 0
    ) {
      throw new Error("Packed Console did not project its bounded update completion");
    }
    const repeatedBootstrapResponse = await fetch(
      `${latestEndpoint.base_url}/local-console/v1/bootstrap`,
      { headers: targetSession.read },
    );
    const repeatedBootstrap = await repeatedBootstrapResponse.json();
    if (
      !repeatedBootstrapResponse.ok ||
      repeatedBootstrap.package_update_completion !== undefined
    ) {
      throw new Error("Packed Console repeated its bounded update completion");
    }
    const installedVersion = runCommand(binPath, ["--version"], {
      cwd: updateRoot,
      env: environment,
    }).stdout.trim();
    if (installedVersion !== options.targetVersion) {
      throw new Error("Packed package update did not install the target version");
    }
    if (
      existsSync(join(tuttiHome, "runtime", "package-update.lock")) ||
      existsSync(join(tuttiHome, "runtime", "package-update.json"))
    ) {
      throw new Error("Packed package update left transient transaction state behind");
    }
  } catch (error) {
    const diagnosticPaths = [
      join(tuttiHome, "logs", "package-update.log"),
      join(tuttiHome, "logs", "console.log"),
      join(tuttiHome, "runtime", "package-update.json"),
      join(tuttiHome, "runtime", "package-update.lock"),
      join(tuttiHome, "runtime", "local-console.json"),
    ];
    const diagnostics = diagnosticPaths
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    throw new Error(
      redactForPackageLog(
        [error instanceof Error ? error.message : String(error), diagnostics]
          .filter(Boolean)
          .join("\n"),
      ),
    );
  } finally {
    if (latestEndpoint !== undefined) {
      await shutdownConsole(latestEndpoint);
    }
    if (sourceConsole?.pid !== undefined) {
      try {
        process.kill(sourceConsole.pid, "SIGTERM");
      } catch {
        // The source Console already exited during the update.
      }
    }
  }
  return { source_version: sourceVersion, target_version: options.targetVersion };
}

try {
  const packDestination = join(smokeRoot, "pack");
  const installRoot = join(smokeRoot, "install");
  const globalRoot = join(smokeRoot, "global");
  mkdirSync(packDestination, { recursive: true });
  mkdirSync(installRoot, { recursive: true });
  mkdirSync(globalRoot, { recursive: true });

  const pack = runNpmPack({
    cwd: staging.root,
    packDestination,
  });
  const files = collectPackFiles(pack);
  assertCliPackageFiles(files);

  const tarballs = readdirSync(packDestination).filter((entry) => entry.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    throw new Error("Expected exactly one packed CLI tarball");
  }

  const tarballPath = join(packDestination, tarballs[0]);
  writeFileSync(
    join(installRoot, "package.json"),
    `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  const install = runCommand(
    "npm",
    ["install", "--package-lock=false", "--no-audit", "--fund=false", tarballPath],
    { cwd: installRoot },
  );
  if (install.stderr.includes("deprecated prebuild-install")) {
    throw new Error("Packed CLI install still emits the deprecated prebuild-install warning");
  }
  assertNoPackageRedactionFixtures(
    `${install.stdout}\n${install.stderr}`,
    "packed CLI install output",
  );

  const packageRoot = packageRootForName(installRoot, CLI_PACKAGE_NAME);
  const installedManifest = readJson(join(packageRoot, "package.json"));
  if (
    installedManifest.name !== "@xfey/tenso" ||
    JSON.stringify(installedManifest.bin) !==
      JSON.stringify({ tenso: "dist/server-shell/cli/cli.js" }) ||
    existsSync(join(installRoot, "node_modules", ".bin", "tutti"))
  ) {
    throw new Error("Packed CLI must expose only the @xfey/tenso package and tenso command");
  }
  requireInstalledFile(join(packageRoot, "dist", "server-shell", "cli", "cli.js"));
  requireInstalledFile(join(packageRoot, "desktop-assets", "macos-handler.applescript"));
  requireInstalledFile(join(packageRoot, "desktop-assets", "Tenso-app.png"));
  requireInstalledFile(join(packageRoot, "desktop-assets", "Tenso.icns"));
  requireInstalledFile(join(packageRoot, "migrations", "0001_init.sql"));
  requireInstalledFile(join(packageRoot, "prompts", "chat-assistant.md"));
  requireInstalledFile(join(packageRoot, "web", "index.html"));
  requireInstalledFile(join(packageRoot, "node_modules", "@tutti", "shared", "dist", "index.js"));
  requireInstalledFile(
    join(packageRoot, "node_modules", "@tutti", "relay-client", "dist", "index.js"),
  );
  requireInstalledFile(join(packageRoot, "node_modules", "@sinclair", "typebox", "package.json"));
  requireInstalledFile(join(packageRoot, "node_modules", "ulid", "package.json"));
  requireInstalledFile(join(packageRoot, "node_modules", "ws", "package.json"));
  requireInstalledFile(join(packageRootForName(installRoot, "prebuild-install"), "package.json"));
  requireInstalledFile(join(packageRootForName(installRoot, "qrcode-terminal"), "package.json"));
  const codexPackageRoot = packageRootForName(installRoot, "@openai/codex");
  const codexBin = join(codexPackageRoot, "bin", "codex.js");
  requireInstalledFile(codexBin);
  const codexVersion = runCommand(process.execPath, [codexBin, "--version"], {
    cwd: installRoot,
    env: { PATH: "/usr/bin:/bin" },
  });
  const codexVersionOutput = `${codexVersion.stdout}\n${codexVersion.stderr}`.trim();
  if (!codexVersionOutput.startsWith("codex-cli ")) {
    throw new Error("Packed CLI install did not expose a runnable @openai/codex binary");
  }
  assertNoPackageRedactionFixtures(codexVersionOutput, "packed CLI Codex version output");

  runCommand(
    "node",
    [
      "--input-type=module",
      "--eval",
      "import Database from 'better-sqlite3'; const db = new Database(':memory:'); db.close();",
    ],
    { cwd: installRoot },
  );

  const binPath = join(installRoot, "node_modules", ".bin", "tenso");
  const smokeTuttiHome = join(smokeRoot, "tutti-home");
  const cliEnvironment = { TUTTI_HOME: smokeTuttiHome };
  const help = runCommand(binPath, ["--help"], { cwd: installRoot });
  const serviceHelp = runCommand(binPath, ["service", "--help"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const serviceStatus = runCommand(binPath, ["service", "status"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const shutdownHelp = runCommand(binPath, ["shutdown", "--help"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const desktopHelp = runCommand(binPath, ["desktop", "--help"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const launchHelp = runCommand(binPath, ["launch", "--help"], { cwd: installRoot });
  const archiveHelp = runCommand(binPath, ["archive", "--help"], { cwd: installRoot });
  const version = runCommand(binPath, ["--version"], { cwd: installRoot });
  const combinedHelp = `${help.stdout}\n${serviceHelp.stdout}\n${shutdownHelp.stdout}\n${desktopHelp.stdout}\n${launchHelp.stdout}\n${archiveHelp.stdout}`;
  if (!combinedHelp.includes("tenso launch [target] [--yes]")) {
    throw new Error("Packed CLI help output did not include the launch command");
  }
  if (!combinedHelp.includes("tenso archive <target> [--yes]")) {
    throw new Error("Packed CLI help output did not include the archive command");
  }
  if (!combinedHelp.includes("tenso service status")) {
    throw new Error("Packed CLI help output did not include the service lifecycle commands");
  }
  if (!combinedHelp.includes("tenso shutdown [--yes]")) {
    throw new Error("Packed CLI help output did not include the machine shutdown command");
  }
  if (!combinedHelp.includes("tenso desktop status")) {
    throw new Error("Packed CLI help output did not include desktop integration commands");
  }
  if (!serviceStatus.stdout.includes("Tenso service: stopped")) {
    throw new Error("Packed CLI service status did not report the isolated service as stopped");
  }
  if (combinedHelp.includes("tenso restart")) {
    throw new Error("Packed CLI help output still includes the removed restart command");
  }
  if (version.stdout.trim() !== pack.version) {
    throw new Error("Packed CLI version output did not match the package version");
  }
  if (combinedHelp.includes("sk-proj") || combinedHelp.includes("host_connection_token")) {
    throw new Error("Packed CLI help output contained secret-like text");
  }
  assertNoPackageRedactionFixtures(combinedHelp, "packed CLI help output");
  assertNoPackageRedactionFixtures(version.stdout, "packed CLI version output");

  const globalInstall = runCommand(
    "npm",
    ["install", "--global", "--prefix", globalRoot, "--no-audit", "--fund=false", tarballPath],
    { cwd: installRoot },
  );
  if (globalInstall.stderr.includes("deprecated prebuild-install")) {
    throw new Error(
      "Packed CLI global install still emits the deprecated prebuild-install warning",
    );
  }
  assertNoPackageRedactionFixtures(
    `${globalInstall.stdout}\n${globalInstall.stderr}`,
    "packed CLI global install output",
  );
  const globalBinPath = join(globalRoot, "bin", "tenso");
  if (existsSync(join(globalRoot, "bin", "tutti"))) {
    throw new Error("Packed CLI global install must not create the previous command alias");
  }
  const globalHelp = runCommand(globalBinPath, ["--help"], { cwd: installRoot });
  const globalServiceHelp = runCommand(globalBinPath, ["service", "--help"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const globalServiceStatus = runCommand(globalBinPath, ["service", "status"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const globalShutdownHelp = runCommand(globalBinPath, ["shutdown", "--help"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const globalDesktopHelp = runCommand(globalBinPath, ["desktop", "--help"], {
    cwd: installRoot,
    env: cliEnvironment,
  });
  const globalArchiveHelp = runCommand(globalBinPath, ["archive", "--help"], {
    cwd: installRoot,
  });
  const globalVersion = runCommand(globalBinPath, ["--version"], { cwd: installRoot });
  if (!globalHelp.stdout.includes("tenso launch [target] [--yes]")) {
    throw new Error("Packed CLI global help output did not include the launch command");
  }
  if (!globalArchiveHelp.stdout.includes("tenso archive <target> [--yes]")) {
    throw new Error("Packed CLI global help output did not include the archive command");
  }
  if (!globalServiceHelp.stdout.includes("tenso service status")) {
    throw new Error("Packed CLI global help output did not include service lifecycle commands");
  }
  if (!globalShutdownHelp.stdout.includes("tenso shutdown [--yes]")) {
    throw new Error("Packed CLI global help output did not include machine shutdown");
  }
  if (!globalDesktopHelp.stdout.includes("tenso desktop status")) {
    throw new Error("Packed CLI global help output did not include desktop integration commands");
  }
  if (!globalServiceStatus.stdout.includes("Tenso service: stopped")) {
    throw new Error("Packed CLI global service status did not report stopped");
  }
  if (globalHelp.stdout.includes("tenso restart")) {
    throw new Error("Packed CLI global help output still includes the removed restart command");
  }
  if (globalVersion.stdout.trim() !== pack.version) {
    throw new Error("Packed CLI global version output did not match the package version");
  }
  assertNoPackageRedactionFixtures(globalHelp.stdout, "packed CLI global help output");
  assertNoPackageRedactionFixtures(globalServiceHelp.stdout, "packed CLI global service help");
  assertNoPackageRedactionFixtures(globalServiceStatus.stdout, "packed CLI global service status");
  assertNoPackageRedactionFixtures(globalShutdownHelp.stdout, "packed CLI global shutdown help");
  assertNoPackageRedactionFixtures(globalDesktopHelp.stdout, "packed CLI global desktop help");
  assertNoPackageRedactionFixtures(
    globalArchiveHelp.stdout,
    "packed CLI global archive help output",
  );
  assertNoPackageRedactionFixtures(globalVersion.stdout, "packed CLI global version output");

  const packageUpdate = await runPackedPackageUpdateSmoke({
    smokeRoot,
    stagingRoot: staging.root,
    targetVersion: pack.version,
  });

  const summary = {
    ...summarizePack(pack, files),
    temp_install: "ok",
    temp_global_install: "ok",
    bin_help: "ok",
    codex_bin: "ok",
    package_update: {
      status: "ok",
      source_version: packageUpdate.source_version,
      target_version: packageUpdate.target_version,
    },
    source_repo_required: false,
    artifact_sha256: createHash("sha256").update(readFileSync(tarballPath)).digest("hex"),
    artifact_retained: artifactDirectory !== undefined,
  };
  assertNoPackageRedactionFixtures(JSON.stringify(summary), "packed CLI smoke summary");

  if (artifactDirectory !== undefined) {
    cpSync(tarballPath, join(artifactDirectory, tarballs[0]), { force: false, errorOnExist: true });
  }

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  staging.cleanup();
  rmSync(smokeRoot, { recursive: true, force: true });
}
