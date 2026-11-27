export const LOCAL_CONSOLE_ACCOUNT_GATE_PATH = "/account/local-console";

const LOCAL_CONSOLE_ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u;

export type LocalConsoleAccountContinuation = {
  accessToken: string;
  localPort: number;
  intent: "authenticate" | "sign_out";
};

export type LocalConsoleAccountReturn = {
  accessToken: string;
  accountDisplayName?: string;
};

function validAccessToken(value: string): boolean {
  return LOCAL_CONSOLE_ACCESS_TOKEN_PATTERN.test(value);
}

function localConsolePort(value: string): number | null {
  if (!/^[1-9]\d{0,4}$/u.test(value)) {
    return null;
  }
  const port = Number(value);
  return Number.isInteger(port) && port <= 65_535 ? port : null;
}

export function createLocalConsoleAccountGateUrl(options: {
  accessToken: string;
  localOrigin: string;
  webBaseUrl: string;
  intent?: LocalConsoleAccountContinuation["intent"];
}): string {
  if (!validAccessToken(options.accessToken)) {
    throw new Error("Local Console account continuation token is invalid.");
  }

  const localOrigin = new URL(options.localOrigin);
  const localPort = localConsolePort(localOrigin.port);
  if (
    localOrigin.protocol !== "http:" ||
    localOrigin.hostname !== "127.0.0.1" ||
    localPort === null
  ) {
    throw new Error("Local Console account continuation requires an exact loopback origin.");
  }

  const gateUrl = new URL(LOCAL_CONSOLE_ACCOUNT_GATE_PATH, options.webBaseUrl);
  gateUrl.search = "";
  gateUrl.hash = new URLSearchParams({
    access_token: options.accessToken,
    local_port: String(localPort),
    ...(options.intent === "sign_out" ? { intent: "sign_out" } : {}),
  }).toString();
  return gateUrl.toString();
}

export function parseLocalConsoleAccountContinuation(
  fragment: string,
): LocalConsoleAccountContinuation | null {
  const value = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  const parameters = new URLSearchParams(value);
  const intentValues = parameters.getAll("intent");
  const intent = intentValues.length === 0 ? "authenticate" : intentValues[0];
  if (
    (parameters.size !== 2 && parameters.size !== 3) ||
    parameters.getAll("access_token").length !== 1 ||
    parameters.getAll("local_port").length !== 1 ||
    intentValues.length > 1 ||
    (parameters.size === 3 && intentValues.length !== 1) ||
    (parameters.size === 2 && intentValues.length !== 0) ||
    (intent !== "authenticate" && intent !== "sign_out")
  ) {
    return null;
  }

  const accessToken = parameters.get("access_token") ?? "";
  const localPort = localConsolePort(parameters.get("local_port") ?? "");
  if (!validAccessToken(accessToken) || localPort === null) {
    return null;
  }

  return { accessToken, localPort, intent };
}

export function createLocalConsoleAccountReturnUrl(
  continuation: LocalConsoleAccountContinuation,
  accountDisplayName: string,
): string {
  const normalizedDisplayName = accountDisplayName.trim();
  if (normalizedDisplayName === "" || normalizedDisplayName.length > 80) {
    throw new Error("Local Console account display name is invalid.");
  }
  const returnUrl = new URL(`http://127.0.0.1:${continuation.localPort}/console`);
  returnUrl.hash = new URLSearchParams({
    access_token: continuation.accessToken,
    account_display_name: normalizedDisplayName,
  }).toString();
  return returnUrl.toString();
}

export function parseLocalConsoleAccountReturn(fragment: string): LocalConsoleAccountReturn | null {
  const value = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  const parameters = new URLSearchParams(value);
  if (
    (parameters.size !== 1 && parameters.size !== 2) ||
    parameters.getAll("access_token").length !== 1 ||
    parameters.getAll("account_display_name").length > 1 ||
    (parameters.size === 2 && parameters.getAll("account_display_name").length !== 1)
  ) {
    return null;
  }

  const accessToken = parameters.get("access_token") ?? "";
  const accountDisplayName = parameters.get("account_display_name")?.trim();
  if (
    !validAccessToken(accessToken) ||
    (accountDisplayName !== undefined &&
      (accountDisplayName === "" || accountDisplayName.length > 80))
  ) {
    return null;
  }

  return {
    accessToken,
    ...(accountDisplayName === undefined ? {} : { accountDisplayName }),
  };
}
