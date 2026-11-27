#!/usr/bin/env node
import { zhHans } from "../../packages/shared/src/i18n/zh-Hans.ts";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareThirdPartySources } from "./third-party.mjs";
import { writeStatusBarIcon } from "./statusbar-icon.mjs";
import {
  assertCliPackageFiles,
  collectPackFiles,
  createCliPackageStaging,
  runNpmPack,
} from "../server/cli-package.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const args = process.argv.slice(2);
const arch = args.includes("--arch") ? args[args.indexOf("--arch") + 1] : process.arch;
if (process.platform !== "darwin" || !["arm64", "x64"].includes(arch))
  throw new Error("Build on macOS with --arch arm64 or --arch x64.");
const pins = JSON.parse(readFileSync(join(here, "dependencies.json"), "utf8"));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const output = join(here, "dist", arch);
const cache = join(root, ".cache", "desktop");
const app = join(output, "Tenso.app");
const resources = join(app, "Contents", "Resources");
const frameworks = join(app, "Contents", "Frameworks");
const development = args.includes("--development");
const suppliedTarball = args.includes("--host-tarball")
  ? resolve(args[args.indexOf("--host-tarball") + 1])
  : undefined;
const [major, minor, patch] = version.split(".").map(Number);
const buildNumber =
  process.env.TENSO_DESKTOP_BUILD_NUMBER ??
  String(major * 100_000_000 + minor * 100_000 + patch * 100 + 1);
if (!/^\d+$/.test(buildNumber)) throw new Error("Invalid desktop build number");

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${basename(command)} failed (${result.status})`);
  return result.stdout;
}
function json(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}
function sha(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
function download(pin) {
  const file = join(cache, "downloads", basename(new URL(pin.url).pathname));
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file) || sha(file) !== pin.sha256) {
    run("/usr/bin/curl", ["--fail", "--location", "--retry", "2", "--output", file, pin.url]);
  }
  if (sha(file) !== pin.sha256) throw new Error(`Checksum mismatch: ${basename(file)}`);
  return file;
}
function extract(archive, directory, strip = false) {
  mkdirSync(directory, { recursive: true });
  run("/usr/bin/tar", [
    "-xf",
    archive,
    "-C",
    directory,
    ...(strip ? ["--strip-components", "1"] : []),
  ]);
}

if (!suppliedTarball && !args.includes("--skip-host-build")) {
  run("npm", ["run", "build"]);
  run("npm", ["run", "prepare:pack", "--workspace", "@tutti/server"]);
}
// An explicit candidate reuses the already verified production Web and Host bytes.
if (!suppliedTarball) {
  // A packaged Console must never fall back to its loopback origin for account/login APIs.
  run("npm", ["run", "build", "--workspace", "@tutti/web"], {
    env: {
      ...process.env,
      VITE_TUTTI_RELAY_URL: "https://tenso.work",
      VITE_TUTTI_FEISHU_WEB_URL: "https://tutti.now",
    },
  });
  run("npm", ["run", "prepare:pack", "--workspace", "@tutti/server"]);
}
mkdirSync(output, { recursive: true });
rmSync(app, { recursive: true, force: true });
mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
mkdirSync(frameworks, { recursive: true });
mkdirSync(resources, { recursive: true });
extract(download(pins.node[arch]), join(resources, "runtime"), true);
extract(download(pins.git[arch]), join(resources, "git"));
const sparkle = join(cache, `Sparkle-${pins.sparkle.version}`);
extract(download(pins.sparkle), sparkle);
cpSync(join(sparkle, "Sparkle.framework"), join(frameworks, "Sparkle.framework"), {
  recursive: true,
  verbatimSymlinks: true,
});
cpSync(join(root, "apps/server/desktop-assets/Tenso.icns"), join(resources, "Tenso.icns"));
await writeStatusBarIcon(resources);

let tarball = suppliedTarball;
if (!tarball) {
  const staging = createCliPackageStaging();
  try {
    const candidate = runNpmPack({ cwd: staging.root, packDestination: output });
    assertCliPackageFiles(collectPackFiles(candidate));
    tarball = join(output, candidate.filename);
  } finally {
    staging.cleanup();
  }
} else {
  const listing = run("/usr/bin/tar", ["-tzf", tarball], { stdio: "pipe", encoding: "utf8" });
  assertCliPackageFiles(
    new Set(
      listing
        .trim()
        .split("\n")
        .map((path) => path.replace(/^package\//, "")),
    ),
  );
}
const host = join(resources, "host");
extract(tarball, host, true);
const hostManifestPath = join(host, "package.json");
const hostManifest = JSON.parse(readFileSync(hostManifestPath, "utf8"));
if (hostManifest.version !== version)
  throw new Error("Host candidate version does not match desktop version");
const repositoryLock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
for (const name of Object.keys(hostManifest.dependencies)) {
  if (!name.startsWith("@tutti/")) {
    const locked = repositoryLock.packages[`node_modules/${name}`];
    if (!locked?.version) throw new Error(`Missing locked runtime dependency: ${name}`);
    hostManifest.dependencies[name] =
      locked.name && locked.name !== name ? `npm:${locked.name}@${locked.version}` : locked.version;
  }
}
json(hostManifestPath, hostManifest);
const node = join(resources, "runtime/bin/node");
const npm = join(resources, "runtime/lib/node_modules/npm/bin/npm-cli.js");
const buildEnv = {
  ...process.env,
  PATH: `${join(resources, "runtime/bin")}:${process.env.PATH}`,
  npm_config_arch: arch,
  npm_config_platform: "darwin",
};
// Install on the build machine only. End users never run an npm install or a compiler.
run(
  node,
  [
    npm,
    "install",
    "--omit=dev",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    `--cpu=${arch}`,
    "--os=darwin",
    "--registry=https://registry.npmjs.org",
  ],
  { cwd: host, env: buildEnv },
);
run(
  node,
  [
    join(host, "node_modules/prebuild-install/bin.js"),
    "--runtime=node",
    "--target=24.21.0",
    `--arch=${arch}`,
    "--platform=darwin",
  ],
  { cwd: join(host, "node_modules/better-sqlite3"), env: buildEnv },
);

const sources = prepareThirdPartySources({ root, here, version, resources });
const manifest = {
  schema_version: 1,
  version,
  build: buildNumber,
  arch,
  minimum_macos: "13.5",
  node: pins.node.version,
  git: pins.git.version,
  sparkle: pins.sparkle.version,
  host_tarball_sha256: sha(tarball),
  dependency_lock_sha256: sha(join(host, "package-lock.json")),
  corresponding_sources: sources,
};
json(join(resources, "desktop-distribution.json"), manifest);
writeFileSync(join(resources, "ui-zh-Hans.json"), JSON.stringify(zhHans));
cpSync(join(here, "dependencies.json"), join(resources, "distribution-dependencies.json"));
const xml = (text) =>
  String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const publicKey = JSON.parse(readFileSync(join(here, "release.json"), "utf8")).sparkle_public_key;
if (!development && !/^[A-Za-z0-9+/]{43}=$/.test(publicKey))
  throw new Error("Set the public Sparkle Ed25519 key for a release build, or use --development.");
const values = {
  CFBundleIdentifier: "work.tenso.desktop",
  CFBundleName: "Tenso",
  CFBundleDisplayName: "Tenso",
  CFBundleExecutable: "Tenso",
  CFBundlePackageType: "APPL",
  CFBundleIconFile: "Tenso.icns",
  CFBundleShortVersionString: version,
  CFBundleVersion: buildNumber,
  LSMinimumSystemVersion: "13.5",
  NSHumanReadableCopyright: "Copyright © Tenso.",
  SUFeedURL: `https://tenso.work/desktop/appcast-${arch}.xml`,
  SUPublicEDKey: publicKey,
};
writeFileSync(
  join(app, "Contents/Info.plist"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${Object.entries(
    values,
  )
    .map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`)
    .join("")}
<key>NSHighResolutionCapable</key><true/>
<key>SUEnableAutomaticChecks</key><true/>
<key>SUAutomaticallyUpdate</key><true/>
<key>SUSendProfileInfo</key><false/>
<key>TensoDevelopmentBuild</key><${development ? "true" : "false"}/>
<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>work.tenso.desktop</string><key>CFBundleURLSchemes</key><array><string>tenso</string></array></dict></array>
</dict></plist>\n`,
);
run("/usr/bin/xcrun", [
  "swiftc",
  "-O",
  "-parse-as-library",
  "-target",
  `${arch === "x64" ? "x86_64" : "arm64"}-apple-macos13.5`,
  "-F",
  frameworks,
  "-framework",
  "Sparkle",
  "-Xlinker",
  "-rpath",
  "-Xlinker",
  "@executable_path/../Frameworks",
  ...readdirSync(join(here, "Sources"))
    .filter((f) => f.endsWith(".swift"))
    .map((f) => join(here, "Sources", f)),
  "-o",
  join(app, "Contents/MacOS/Tenso"),
]);

const notices = [
  "Tenso macOS distribution — third-party software",
  "",
  "Node.js " +
    pins.node.version +
    " — runtime/LICENSE; source https://nodejs.org/dist/v" +
    pins.node.version +
    "/",
  "Git " +
    pins.git.version +
    " — GPL-2.0; portable distribution and corresponding build sources: https://github.com/desktop/dugite-native/tree/v2.53.0-4",
  "Sparkle " +
    pins.sparkle.version +
    " — MIT; Sparkle-LICENSE; source https://github.com/sparkle-project/Sparkle/tree/" +
    pins.sparkle.version,
  "",
  "Host runtime dependency licenses are retained with each package under host/node_modules.",
];
writeFileSync(join(resources, "THIRD-PARTY-NOTICES.txt"), notices.join("\n") + "\n");
const sparkleLicense = ["LICENSE", "LICENSE.txt"].find((name) => existsSync(join(sparkle, name)));
if (sparkleLicense) cpSync(join(sparkle, sparkleLicense), join(resources, "Sparkle-LICENSE"));
json(join(output, "build-manifest.json"), manifest);
console.log(`Built ${app}`);
