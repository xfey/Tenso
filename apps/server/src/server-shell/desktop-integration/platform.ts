import { spawnSync } from "node:child_process";

export type DesktopPlatform = "darwin" | "linux";

export type DesktopInstallationIdentity = {
  packageVersion: string;
  nodeExecutable: string;
  cliEntrypoint: string;
};

export type DesktopEntryInspection = "missing" | "owned" | "conflict";

export type DesktopPlatformAdapter = {
  platform: DesktopPlatform;
  entryPath: string;
  inspect: () => DesktopEntryInspection;
  install: (identity: DesktopInstallationIdentity) => void;
  remove: () => void;
};

export type DesktopCommandResult = {
  status: number | null;
  stdout: string;
  stderr: string;
};

export type DesktopCommandRunner = (
  executable: string,
  args: readonly string[],
) => DesktopCommandResult;

export const runDesktopCommand: DesktopCommandRunner = (executable, args) => {
  const result = spawnSync(executable, [...args], {
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
};

export function requireDesktopCommand(
  runner: DesktopCommandRunner,
  executable: string,
  args: readonly string[],
  description: string,
): DesktopCommandResult {
  const result = runner(executable, args);
  if (result.status !== 0) {
    throw new Error(`${description} failed.`);
  }
  return result;
}
