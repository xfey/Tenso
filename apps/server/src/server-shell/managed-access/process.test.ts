import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { NativeManagedState } from "./state.js";
import { ManagedPrivateStore } from "./private-store.js";

const roots: string[] = [],
  children: ChildProcess[] = [];
const origin = "https://relay.example.test";
afterEach(async () => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await exited;
    }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tutti-native-process-"));
  roots.push(root);
  const home = join(root, "home"),
    workspace = join(root, "workspace");
  mkdirSync(workspace);
  return { home, workspace };
}
function child(source: string) {
  const processHandle = spawn(
    process.execPath,
    ["--conditions=development", "--import", "tsx", "--input-type=module"],
    {
      cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  children.push(processHandle);
  let output = "",
    errors = "";
  processHandle.stdout.on("data", (data: Buffer) => {
    output += data.toString();
  });
  processHandle.stderr.on("data", (data: Buffer) => {
    errors += data.toString();
  });
  const completion = new Promise<string>((resolve, reject) => {
    processHandle.once("error", reject);
    processHandle.once("exit", (code, signal) =>
      code === 0 || signal === "SIGKILL"
        ? resolve(output)
        : reject(new Error(errors.slice(0, 400))),
    );
  });
  processHandle.stdin.end(source);
  return { processHandle, completion };
}

it("separate native processes converge on one persisted installation without touching the workspace", async () => {
  const f = fixture();
  const module = new URL("./state.ts", import.meta.url).href;
  const source = `import { NativeManagedState } from ${JSON.stringify(module)};
    const state = new NativeManagedState(${JSON.stringify({ tuttiHome: f.home, relayUrl: origin })});
    process.stdout.write(state.installation().installation_ref);`;
  const refs = await Promise.all([
    child(source).completion,
    child(source).completion,
    child(source).completion,
  ]);
  expect(new Set(refs).size).toBe(1);
  expect(refs[0]).toBe(
    new NativeManagedState({ tuttiHome: f.home, relayUrl: origin }).installation().installation_ref,
  );
  expect(readdirSync(f.workspace)).toEqual([]);
}, 15_000);

it("process death releases the native journal mutex without stale-file deletion", async () => {
  const f = fixture();
  const state = new NativeManagedState({ tuttiHome: f.home, relayUrl: origin });
  const installation = state.installation();
  const root = join(
    f.home,
    "credentials",
    "managed",
    createHash("sha256").update(origin).digest("hex"),
  );
  const module = new URL("./private-store.ts", import.meta.url).href;
  const worker = child(`import { writeSync } from 'node:fs';
    import { ManagedPrivateStore } from ${JSON.stringify(module)};
    new ManagedPrivateStore(${JSON.stringify(root)}).transaction(() => {
      writeSync(1, 'locked');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    });`);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fixture lock did not start")), 5000);
    worker.processHandle.stdout.on("data", (data: Buffer) => {
      if (data.toString().includes("locked")) {
        clearTimeout(timer);
        resolve();
      }
    });
    worker.completion.catch((error: unknown) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error("Fixture subprocess failed"));
    });
  });
  expect(() => new ManagedPrivateStore(root).transaction(() => true)).toThrow("managed_state_busy");
  worker.processHandle.kill("SIGKILL");
  await worker.completion;
  expect(state.installation()).toEqual(installation);
  expect(new ManagedPrivateStore(root).transaction(() => true)).toBe(true);
}, 15_000);
