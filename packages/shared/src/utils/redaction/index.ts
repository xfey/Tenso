export const REDACTION_LABELS = {
  providerApiKey: "[REDACTED:provider_api_key]",
  bearerToken: "[REDACTED:bearer_token]",
  cookie: "[REDACTED:cookie]",
  joinToken: "[REDACTED:join_token]",
  runtimeToken: "[REDACTED:runtime_token]",
  hostSecret: "[REDACTED:host_secret]",
  localPath: "[REDACTED:local_path]",
} as const;

export const REDACTION_FIXTURES = [
  "sk-proj-example-secret",
  "Authorization: Bearer example-token",
  "Cookie: tutti_session=example-session",
  "Cookie: tutti_preview_session=example-preview-session",
  "Cookie: tutti_feishu_session=example-feishu-session",
  "https://opaque.preview.tenso.work/__tutti_preview_bootstrap#token=example-preview-token",
  "http://127.0.0.1:4370/join/example-join-token",
  "http://127.0.0.1:4370/api/v1/join/example-join-token/accept",
  "http://127.0.0.1:4371/setup?token=example-runtime-token",
  "host_connection_token=example-host-token",
  "host_registration_secret=example-host-secret",
  "TUTTI_FEISHU_APP_SECRET=example-feishu-app-secret",
  "authorization_code=example-feishu-authorization-code",
  "app_access_token=example-feishu-app-token",
  "user_access_token=example-feishu-user-token",
  "refresh_token=example-feishu-refresh-token",
  "/Users/example/.tutti/auth.json",
  "/Users/example/project/.git/config",
  "/Users/example/.tutti/projects/proj_123/runs/act_123",
  "OPENAI_API_KEY=example",
] as const;

type RedactionRule = {
  pattern: RegExp;
  replacement: string;
};

const TEXT_REDACTION_RULES: readonly RedactionRule[] = [
  {
    pattern: /\bOPENAI_API_KEY\s*=\s*[^\s"'`]+/giu,
    replacement: `OPENAI_API_KEY=${REDACTION_LABELS.providerApiKey}`,
  },
  {
    pattern: /\bAuthorization:\s*Bearer\s+[^\s,;"'`]+/giu,
    replacement: `Authorization: Bearer ${REDACTION_LABELS.bearerToken}`,
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gu,
    replacement: `Bearer ${REDACTION_LABELS.bearerToken}`,
  },
  {
    pattern: /\bCookie:\s*[^\n\r]+/giu,
    replacement: `Cookie: ${REDACTION_LABELS.cookie}`,
  },
  {
    pattern: /\btutti_session\s*=\s*[^;\s,]+/giu,
    replacement: `tutti_session=${REDACTION_LABELS.cookie}`,
  },
  {
    pattern: /\btutti_preview_session\s*=\s*[^;\s,]+/giu,
    replacement: `tutti_preview_session=${REDACTION_LABELS.cookie}`,
  },
  {
    pattern: /\btutti_feishu_session\s*=\s*[^;\s,]+/giu,
    replacement: `tutti_feishu_session=${REDACTION_LABELS.cookie}`,
  },
  {
    pattern: /(https?:\/\/[^\s"'`]+\/__tutti_preview_bootstrap)#token=[A-Za-z0-9._~+/%=-]+/giu,
    replacement: `$1#token=${REDACTION_LABELS.bearerToken}`,
  },
  {
    pattern: /(^|[\s"'`])\/__tutti_preview_bootstrap#token=[A-Za-z0-9._~+/%=-]+/giu,
    replacement: `$1/__tutti_preview_bootstrap#token=${REDACTION_LABELS.bearerToken}`,
  },
  {
    pattern: /https?:\/\/[^\s"'`]+\/api\/v1\/join\/[A-Za-z0-9._~+/-]+\/accept/giu,
    replacement: `https://[REDACTED:host]/api/v1/join/${REDACTION_LABELS.joinToken}/accept`,
  },
  {
    pattern: /https?:\/\/[^\s"'`]+\/join\/[A-Za-z0-9._~+/-]+/giu,
    replacement: `https://[REDACTED:host]/join/${REDACTION_LABELS.joinToken}`,
  },
  {
    pattern: /(^|[\s"'`])\/api\/v1\/join\/[A-Za-z0-9._~+/-]+\/accept/giu,
    replacement: `$1/api/v1/join/${REDACTION_LABELS.joinToken}/accept`,
  },
  {
    pattern: /(^|[\s"'`])\/join\/[A-Za-z0-9._~+/-]+/giu,
    replacement: `$1/join/${REDACTION_LABELS.joinToken}`,
  },
  {
    pattern: /(https?:\/\/[^\s"'`]+\/setup)\?token=[A-Za-z0-9._~+/-]+/giu,
    replacement: `$1?token=${REDACTION_LABELS.runtimeToken}`,
  },
  {
    pattern: /(^|[\s"'`])\/setup\?token=[A-Za-z0-9._~+/-]+/giu,
    replacement: `$1/setup?token=${REDACTION_LABELS.runtimeToken}`,
  },
  {
    pattern: /\bhost_connection_token\s*=\s*[^\s"'`&]+/giu,
    replacement: `host_connection_token=${REDACTION_LABELS.hostSecret}`,
  },
  {
    pattern: /\bhost_registration_secret\s*=\s*[^\s"'`&]+/giu,
    replacement: `host_registration_secret=${REDACTION_LABELS.hostSecret}`,
  },
  {
    pattern: /\bTUTTI_FEISHU_APP_SECRET\s*=\s*[^\s"'`&]+/giu,
    replacement: `TUTTI_FEISHU_APP_SECRET=${REDACTION_LABELS.hostSecret}`,
  },
  {
    pattern:
      /\b(authorization_code|app_access_token|user_access_token|refresh_token)\s*=\s*[^\s"'`&,]+/giu,
    replacement: `$1=${REDACTION_LABELS.bearerToken}`,
  },
  {
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{8,}\b/gu,
    replacement: REDACTION_LABELS.providerApiKey,
  },
  {
    pattern:
      /(^|[\s"'=:(])((?:\/Users\/|\/home\/|\/private\/var\/folders\/|\/var\/folders\/)[^\s"',)]+)/gu,
    replacement: `$1${REDACTION_LABELS.localPath}`,
  },
];

function replacementForSensitiveKey(key: string): string | undefined {
  const normalized = key.toLowerCase();

  if (normalized.endsWith("_ref") || normalized.endsWith("_id")) {
    return undefined;
  }

  if (normalized === "authorization" || normalized.includes("bearer")) {
    return REDACTION_LABELS.bearerToken;
  }

  if (normalized === "openai_api_key" || normalized.endsWith("api_key")) {
    return REDACTION_LABELS.providerApiKey;
  }

  if (normalized === "cookie" || normalized.includes("session_cookie")) {
    return REDACTION_LABELS.cookie;
  }

  if (normalized.includes("join_token")) {
    return REDACTION_LABELS.joinToken;
  }

  if (
    normalized.includes("host_connection_token") ||
    normalized.includes("host_registration_secret") ||
    normalized.includes("host_secret")
  ) {
    return REDACTION_LABELS.hostSecret;
  }

  if (normalized.endsWith("_token") || normalized === "token") {
    return REDACTION_LABELS.bearerToken;
  }

  if (normalized.includes("secret")) {
    return REDACTION_LABELS.hostSecret;
  }

  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function redactText(value: string): string {
  let redacted = value;

  for (const rule of TEXT_REDACTION_RULES) {
    redacted = redacted.replace(rule.pattern, rule.replacement);
  }

  return redacted;
}

export function redactValue(value: unknown): unknown {
  if (typeof value === "string") {
    return redactText(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }

  if (isRecord(value)) {
    const redacted: Record<string, unknown> = {};

    for (const [key, nested] of Object.entries(value)) {
      redacted[key] = replacementForSensitiveKey(key) ?? redactValue(nested);
    }

    return redacted;
  }

  return value;
}

export type RedactedError = {
  name: string;
  message: string;
  stack?: string;
};

export function redactError(error: unknown): unknown {
  if (error instanceof Error) {
    const redacted: RedactedError = {
      name: error.name,
      message: redactText(error.message),
    };

    if (error.stack !== undefined) {
      redacted.stack = redactText(error.stack);
    }

    return redacted;
  }

  return redactValue(error);
}

export function redactAndTruncateText(value: string, maxLength: number): string {
  if (!Number.isInteger(maxLength) || maxLength < 0) {
    throw new RangeError("maxLength must be a non-negative integer");
  }

  const redacted = redactText(value);
  if (redacted.length <= maxLength) {
    return redacted;
  }

  if (maxLength <= 3) {
    return ".".repeat(maxLength);
  }

  return `${redacted.slice(0, maxLength - 3)}...`;
}
