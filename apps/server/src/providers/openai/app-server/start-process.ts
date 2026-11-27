import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import {
  buildCodexAppServerProcessPlan,
  type CodexAppServerConfigOverride,
} from "../codex-app-server.js";
import { createManagedProcess } from "./invocation-lifecycle.js";
import { buildCodexAppServerProviderConfigOverrides } from "./provider-config.js";
import { createCodexProviderTransport, type CodexProviderTransport } from "./provider-transport.js";
import { createCodexSpawnEnv } from "./runtime-helpers.js";

/** Shared startup: all adapters own the same invocation-local transport. */
export async function startCodexAppServerProcess(options: {
  apiBaseUrl?: string;
  apiKey: string;
  codexHome: string;
  tempRoot: string;
  codexCommand?: string;
  baseEnv?: NodeJS.ProcessEnv;
  configOverrides?: CodexAppServerConfigOverride[];
}) {
  let transport: CodexProviderTransport | undefined;
  try {
    transport = await createCodexProviderTransport(options);
    const plan = buildCodexAppServerProcessPlan({
      codexHome: options.codexHome,
      configOverrides: [
        ...buildCodexAppServerProviderConfigOverrides(transport),
        ...(options.configOverrides ?? []),
      ],
      ...(options.codexCommand === undefined ? {} : { codexCommand: options.codexCommand }),
    });
    const managedProcess = createManagedProcess(
      spawn(plan.command, plan.args, {
        cwd: process.cwd(),
        detached: process.platform !== "win32",
        env: createCodexSpawnEnv(options.codexHome, options.baseEnv ?? process.env),
        stdio: "pipe",
      }),
    );
    return { managedProcess, transport };
  } catch (error) {
    await transport?.close();
    await rm(options.tempRoot, { recursive: true, force: true });
    throw error;
  }
}
