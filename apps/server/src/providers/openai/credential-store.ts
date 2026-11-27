import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { ProjectId } from "@tutti/shared/ids";
import { REDACTION_LABELS } from "@tutti/shared/utils";

import { OPENAI_API_KEY_AUTH_KIND, OPENAI_PROVIDER } from "./model-config.js";
import { readJsonFile, writePrivateJsonFile } from "./machine-local-files.js";

export type OpenAiCredentialRef = `cred_${string}`;

export type StoredOpenAiApiKeyCredential = {
  provider: typeof OPENAI_PROVIDER;
  auth_kind: typeof OPENAI_API_KEY_AUTH_KIND;
  secret: string;
  created_at: string;
  updated_at: string;
};

type TuttiAuthFile = {
  schema_version: 1;
  openai: {
    credentials: Record<OpenAiCredentialRef, StoredOpenAiApiKeyCredential>;
  };
};

export type WriteOpenAiApiKeyCredentialOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  credentialRef: OpenAiCredentialRef;
  apiKey: string;
  now?: () => Date;
};

const CREDENTIAL_REF_PATTERN = /^cred_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const OPENAI_API_KEY_PATTERN = /^[\x21-\x7E]{8,4096}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class OpenAiCredentialStoreError extends Error {
  constructor(
    public readonly code:
      | "invalid_credential_ref"
      | "invalid_api_key"
      | "credential_missing"
      | "credential_parse_failed"
      | "credential_invalid",
  ) {
    super(`OpenAI credential store error: ${code}`);
    this.name = "OpenAiCredentialStoreError";
  }
}

export function isOpenAiCredentialRef(value: string): value is OpenAiCredentialRef {
  return CREDENTIAL_REF_PATTERN.test(value);
}

export function createOpenAiCredentialRef(): OpenAiCredentialRef {
  return `cred_${randomBytes(16).toString("hex")}`;
}

export function assertOpenAiCredentialRef(value: string): asserts value is OpenAiCredentialRef {
  if (!isOpenAiCredentialRef(value)) {
    throw new OpenAiCredentialStoreError("invalid_credential_ref");
  }
}

export function isOpenAiApiKey(value: string): boolean {
  return OPENAI_API_KEY_PATTERN.test(value);
}

export function createRedactedOpenAiApiKeyLabel(apiKey: string): string {
  if (!isOpenAiApiKey(apiKey)) {
    return REDACTION_LABELS.providerApiKey;
  }

  const prefix = apiKey.startsWith("sk-proj-")
    ? "sk-proj"
    : apiKey.startsWith("sk-")
      ? "sk"
      : "key";
  return `${prefix}...${apiKey.slice(-4)}`;
}

export function resolveOpenAiCredentialPath(
  tuttiHome: string,
  projectId: ProjectId,
  credentialRef?: OpenAiCredentialRef,
): string {
  if (credentialRef !== undefined) {
    assertOpenAiCredentialRef(credentialRef);
  }

  return join(tuttiHome, "projects", projectId, "auth.json");
}

export function openAiCredentialExists(
  tuttiHome: string,
  projectId: ProjectId,
  credentialRef: OpenAiCredentialRef,
): boolean {
  if (!existsSync(resolveOpenAiCredentialPath(tuttiHome, projectId))) {
    return false;
  }

  try {
    readOpenAiApiKeyCredential(tuttiHome, projectId, credentialRef);
    return true;
  } catch {
    return false;
  }
}

function emptyAuthFile(): TuttiAuthFile {
  return {
    schema_version: 1,
    openai: {
      credentials: {},
    },
  };
}

function parseAuthFile(value: unknown): TuttiAuthFile {
  if (
    !isRecord(value) ||
    value.schema_version !== 1 ||
    !isRecord(value.openai) ||
    !isRecord(value.openai.credentials)
  ) {
    throw new OpenAiCredentialStoreError("credential_invalid");
  }

  const credentials: Record<OpenAiCredentialRef, StoredOpenAiApiKeyCredential> = {};
  for (const [credentialRef, rawCredential] of Object.entries(value.openai.credentials)) {
    if (!isOpenAiCredentialRef(credentialRef)) {
      throw new OpenAiCredentialStoreError("credential_invalid");
    }
    if (
      !isRecord(rawCredential) ||
      rawCredential.provider !== OPENAI_PROVIDER ||
      rawCredential.auth_kind !== OPENAI_API_KEY_AUTH_KIND ||
      typeof rawCredential.secret !== "string" ||
      !isOpenAiApiKey(rawCredential.secret) ||
      typeof rawCredential.created_at !== "string" ||
      typeof rawCredential.updated_at !== "string"
    ) {
      throw new OpenAiCredentialStoreError("credential_invalid");
    }

    credentials[credentialRef] = {
      provider: rawCredential.provider,
      auth_kind: rawCredential.auth_kind,
      secret: rawCredential.secret,
      created_at: rawCredential.created_at,
      updated_at: rawCredential.updated_at,
    };
  }

  return {
    schema_version: 1,
    openai: { credentials },
  };
}

function readAuthFile(tuttiHome: string, projectId: ProjectId): TuttiAuthFile {
  const readResult = readJsonFile(resolveOpenAiCredentialPath(tuttiHome, projectId));
  if (readResult.kind === "missing") {
    return emptyAuthFile();
  }
  if (readResult.kind === "parse_failed") {
    throw new OpenAiCredentialStoreError("credential_parse_failed");
  }

  return parseAuthFile(readResult.value);
}

export function writeOpenAiApiKeyCredential(
  options: WriteOpenAiApiKeyCredentialOptions,
): StoredOpenAiApiKeyCredential {
  assertOpenAiCredentialRef(options.credentialRef);
  if (!isOpenAiApiKey(options.apiKey)) {
    throw new OpenAiCredentialStoreError("invalid_api_key");
  }

  const now = (options.now ?? (() => new Date()))().toISOString();
  const credential: StoredOpenAiApiKeyCredential = {
    provider: OPENAI_PROVIDER,
    auth_kind: OPENAI_API_KEY_AUTH_KIND,
    secret: options.apiKey,
    created_at: now,
    updated_at: now,
  };

  const authFile: TuttiAuthFile = {
    schema_version: 1,
    openai: {
      credentials: {
        [options.credentialRef]: credential,
      },
    },
  };
  writePrivateJsonFile(resolveOpenAiCredentialPath(options.tuttiHome, options.projectId), authFile);

  return credential;
}

export function readOpenAiApiKeyCredential(
  tuttiHome: string,
  projectId: ProjectId,
  credentialRef: OpenAiCredentialRef,
): StoredOpenAiApiKeyCredential {
  assertOpenAiCredentialRef(credentialRef);
  const credential = readAuthFile(tuttiHome, projectId).openai.credentials[credentialRef];
  if (credential === undefined) {
    throw new OpenAiCredentialStoreError("credential_missing");
  }

  return credential;
}
