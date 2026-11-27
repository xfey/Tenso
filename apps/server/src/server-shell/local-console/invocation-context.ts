import { delimiter, dirname, resolve } from "node:path";

export const LOCAL_CONSOLE_INVOCATION_ENV_KEYS = [
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "PATH",
  "TUTTI_HOST_ENDPOINT_HOST",
  "TUTTI_HOST_ENDPOINT_PORT",
  "TUTTI_RELAY_URL",
  "WAYLAND_DISPLAY",
  "XDG_CURRENT_DESKTOP",
] as const;

export type LocalConsoleInvocationEnvironment = Partial<
  Record<(typeof LOCAL_CONSOLE_INVOCATION_ENV_KEYS)[number], string>
>;

export type LocalConsoleInvocationContext =
  | {
      source: "terminal";
      currentDirectory: string;
      environment: LocalConsoleInvocationEnvironment;
    }
  | {
      source: "desktop";
      environment: LocalConsoleInvocationEnvironment;
    };

function mergeExecutablePaths(
  values: readonly (string | undefined)[],
  runtimeExecutablePath: string,
): string {
  const entries = [dirname(runtimeExecutablePath), ...values.flatMap((value) => value?.split(delimiter) ?? [])]
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return [...new Set(entries)].join(delimiter);
}

export function collectLocalConsoleInvocationEnvironment(
  env: NodeJS.ProcessEnv,
): LocalConsoleInvocationEnvironment {
  const environment: LocalConsoleInvocationEnvironment = {};
  for (const key of LOCAL_CONSOLE_INVOCATION_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined && value !== "") {
      environment[key] = value;
    }
  }
  return environment;
}

export function createLocalConsoleInvocationContext(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
}): LocalConsoleInvocationContext {
  return {
    source: "terminal",
    currentDirectory: resolve(options.cwd),
    environment: collectLocalConsoleInvocationEnvironment(options.env),
  };
}

export function createDesktopLocalConsoleInvocationContext(options: {
  env: NodeJS.ProcessEnv;
}): LocalConsoleInvocationContext {
  return {
    source: "desktop",
    environment: collectLocalConsoleInvocationEnvironment(options.env),
  };
}

export function createLocalConsoleServiceEnvironment(options: {
  env: NodeJS.ProcessEnv;
  tuttiHome: string;
  runtimeExecutablePath?: string;
}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { TUTTI_HOME: options.tuttiHome };
  for (const key of [
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "LOGNAME",
    "PATH",
    "TMPDIR",
    "USER",
  ] as const) {
    const value = options.env[key];
    if (value !== undefined && value !== "") {
      environment[key] = value;
    }
  }
  environment.PATH = mergeExecutablePaths(
    [environment.PATH],
    options.runtimeExecutablePath ?? process.execPath,
  );
  return environment;
}

export function createLocalConsoleOperationEnvironment(options: {
  serviceEnvironment: NodeJS.ProcessEnv;
  invocationEnvironment: LocalConsoleInvocationEnvironment;
  tuttiHome: string;
  runtimeExecutablePath?: string;
}): NodeJS.ProcessEnv {
  const executablePath = mergeExecutablePaths(
    [options.invocationEnvironment.PATH, options.serviceEnvironment.PATH],
    options.runtimeExecutablePath ?? process.execPath,
  );
  return {
    ...options.serviceEnvironment,
    ...options.invocationEnvironment,
    PATH: executablePath,
    TUTTI_HOME: options.tuttiHome,
  };
}
