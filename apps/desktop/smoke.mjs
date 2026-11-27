import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const arch = process.argv[2] ?? "arm64";
const base = resolve(`apps/desktop/dist/${arch}/Tenso.app/Contents/Resources`);
const home = mkdtempSync(join(tmpdir(), "tenso-desktop-isolated-"));
const env = {
  HOME: home,
  TUTTI_HOME: join(home, ".tutti"),
  PATH: `${base}/runtime/bin:${base}/git/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  LANG: "en_US.UTF-8",
  TMPDIR: tmpdir(),
};
const run = (args, cwd = home) => {
  const r = spawnSync(args[0], args.slice(1), {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  if (r.status !== 0) throw new Error(r.error?.code ?? r.stderr ?? "dependency failed");
  return r.stdout.trim();
};
console.log({
  arch,
  node: run([`${base}/runtime/bin/node`, "--version"]),
  git: run([`${base}/git/bin/git`, "--version"]),
  npm: run([
    `${base}/runtime/bin/node`,
    `${base}/runtime/lib/node_modules/npm/bin/npm-cli.js`,
    "--version",
  ]),
  git_credentials: run([`${base}/git/libexec/git-core/git-credential-manager`, "--version"]),
  git_lfs: run([`${base}/git/libexec/git-core/git-lfs`, "version"]),
});
run([`${base}/git/bin/git`, "init", "project"]);
run([`${base}/git/bin/git`, "-C", join(home, "project"), "status", "--porcelain"]);
console.log(
  run([
    `${base}/runtime/bin/node`,
    "--input-type=module",
    "-e",
    `import {createRequire} from 'node:module';const require=createRequire(${JSON.stringify(base + "/host/package.json")});const Database=require('better-sqlite3');const db=new Database(':memory:');console.log('sqlite',db.prepare('select 1 as ok').get().ok);db.close();await require('sharp')({create:{width:2,height:2,channels:3,background:'#fff'}}).png().toBuffer();console.log('image ok');`,
  ]),
);
console.log(
  run([
    `${base}/runtime/bin/node`,
    `${base}/host/node_modules/@openai/codex/bin/codex.js`,
    "--version",
  ]),
);
const cli = `${base}/host/dist/server-shell/cli/cli.js`;
const p = spawn(`${base}/runtime/bin/node`, [cli, "internal", "desktop-runtime"], {
  env,
  stdio: ["pipe", "pipe", "pipe"],
});
let buffer = "";
const callbacks = [];
p.stdout.on("data", (chunk) => {
  buffer += chunk;
  while (buffer.includes("\n")) {
    const at = buffer.indexOf("\n"),
      line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    const reply = JSON.parse(line);
    if (reply.status !== "progress") callbacks.shift()?.(reply);
  }
});
let id = 0;
const send = (action) =>
  new Promise((resolve) => {
    callbacks.push(resolve);
    p.stdin.write(JSON.stringify({ id: ++id, action }) + "\n");
  });
for (const action of ["boot", "status", "quit"]) {
  const r = await send(action);
  if (r.status !== (action === "quit" ? "stopped" : "ready")) throw new Error(JSON.stringify(r));
  delete r.open_url;
  console.log(action, r);
}
p.stdin.end();
await new Promise((resolve) => p.on("exit", resolve));
rmSync(home, { recursive: true, force: true });
console.log({ arch, passed: true });
