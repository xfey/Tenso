import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type QrCodeTerminal = {
  generate: (
    input: string,
    options: { small?: boolean },
    callback: (output: string) => void,
  ) => void;
};

const OSC8_START = "\u001B]8;;";
const OSC8_END = "\u001B]8;;\u001B\\";

function isTerminalSafeHttpUrl(value: string): boolean {
  if (!value.startsWith("http://") && !value.startsWith("https://")) {
    return false;
  }

  return Array.from(value).every((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && codePoint > 0x1f && codePoint !== 0x7f;
  });
}

export function formatTerminalLink(value: string, options: { hyperlinks?: boolean } = {}): string {
  if (options.hyperlinks !== true || !isTerminalSafeHttpUrl(value)) {
    return value;
  }

  return `${OSC8_START}${value}\u001B\\${value}${OSC8_END}`;
}

export function renderTerminalQr(input: string): string {
  const qrcode = require("qrcode-terminal") as QrCodeTerminal;
  let output = "";
  qrcode.generate(input, { small: true }, (rendered) => {
    output = rendered;
  });

  return output.trimEnd();
}

export function formatJoinLinkValidity(options: {
  expiresAt?: string;
  reusable?: boolean;
  now?: Date;
  includeRemaining?: boolean;
}): string {
  if (options.expiresAt !== undefined) {
    const expiresAt = new Date(options.expiresAt);
    if (!Number.isNaN(expiresAt.getTime())) {
      if (options.includeRemaining === false) {
        return `Join link valid until: ${options.expiresAt}`;
      }

      const now = options.now ?? new Date();
      const remainingMs = expiresAt.getTime() - now.getTime();
      const suffix =
        remainingMs <= 0
          ? "expired"
          : `about ${Math.ceil(remainingMs / 60_000).toString()} min`;
      return `Join link valid until: ${options.expiresAt} (${suffix})`;
    }
  }

  if (options.reusable === true) {
    return "Join link validity: reusable; expiration was not reported.";
  }

  return "Join link validity: expiration was not reported.";
}
