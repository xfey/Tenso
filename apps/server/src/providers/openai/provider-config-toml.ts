import { OPENAI_PROVIDER } from "./model-config.js";
import { OpenAiProviderConfigError } from "./provider-config-errors.js";
import type { OpenAiProviderConfig } from "./provider-config.js";

const CONFIG_TOML_SCHEMA_VERSION = 1;
const CONFIG_ROOT_KEYS = new Set(["schema_version"]);
const CONFIG_SECTIONS = new Set(["provider.openai"]);
const PROJECT_OPENAI_TOML_KEYS = new Set([
  "auth_kind",
  "credential_ref",
  "redacted_key",
  "default_model",
  "base_url",
  "organization_id",
  "openai_project_id",
  "validated_at",
]);

type TomlScalar = string | number;
type ParsedTomlDocument = {
  root: Record<string, TomlScalar>;
  sections: Record<string, Record<string, TomlScalar>>;
};

function parseTomlScalar(value: string): TomlScalar {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/gu, '"').replace(/\\\\/gu, "\\");
  }

  const parsed = Number(trimmed);
  if (Number.isInteger(parsed)) {
    return parsed;
  }

  throw new OpenAiProviderConfigError("toml_parse_failed");
}

export function parseTuttiConfigToml(raw: string): ParsedTomlDocument {
  const document: ParsedTomlDocument = {
    root: {},
    sections: {},
  };
  let currentSection: string | null = null;

  for (const rawLine of raw.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const sectionMatch = /^\[([A-Za-z0-9_.-]+)\]$/u.exec(line);
    if (sectionMatch !== null) {
      const sectionName = sectionMatch[1];
      if (sectionName === undefined) {
        throw new OpenAiProviderConfigError("toml_parse_failed");
      }
      currentSection = sectionName;
      document.sections[currentSection] ??= {};
      continue;
    }

    const assignmentMatch = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/u.exec(line);
    const key = assignmentMatch?.[1];
    const rawValue = assignmentMatch?.[2];
    if (key === undefined || rawValue === undefined) {
      throw new OpenAiProviderConfigError("toml_parse_failed");
    }

    const target =
      currentSection === null ? document.root : (document.sections[currentSection] ??= {});
    target[key] = parseTomlScalar(rawValue);
  }

  return document;
}

function assertTomlKeys(value: Record<string, TomlScalar>, allowedKeys: Set<string>): void {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new OpenAiProviderConfigError("unknown_field", key);
    }
  }
}

export function parseTomlOpenAiSection(options: {
  document: ParsedTomlDocument;
}): Record<string, unknown> {
  assertTomlKeys(options.document.root, CONFIG_ROOT_KEYS);
  if (options.document.root.schema_version !== CONFIG_TOML_SCHEMA_VERSION) {
    throw new OpenAiProviderConfigError("invalid_field", "schema_version");
  }

  for (const section of Object.keys(options.document.sections)) {
    if (!CONFIG_SECTIONS.has(section)) {
      throw new OpenAiProviderConfigError("unknown_field", section);
    }
  }

  const openAiSection = options.document.sections["provider.openai"];
  if (openAiSection === undefined) {
    throw new OpenAiProviderConfigError("invalid_provider", "provider.openai");
  }

  assertTomlKeys(openAiSection, PROJECT_OPENAI_TOML_KEYS);

  return {
    provider: OPENAI_PROVIDER,
    auth_kind: openAiSection.auth_kind,
    credential_ref: openAiSection.credential_ref,
    redacted_key: openAiSection.redacted_key,
    default_model: openAiSection.default_model,
    api_base_url: openAiSection.base_url,
    organization_id: openAiSection.organization_id,
    openai_project_id: openAiSection.openai_project_id,
    validated_at: openAiSection.validated_at,
  };
}

function tomlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

function appendTomlString(lines: string[], key: string, value: string | undefined): void {
  if (value !== undefined) {
    lines.push(`${key} = ${tomlString(value)}`);
  }
}

export function formatProjectOpenAiProviderConfig(config: OpenAiProviderConfig): string {
  const lines = ["schema_version = 1", "", "[provider.openai]"];
  lines.push(`auth_kind = ${tomlString(config.auth_kind)}`);
  lines.push(`credential_ref = ${tomlString(config.credential_ref)}`);
  lines.push(`redacted_key = ${tomlString(config.redacted_key)}`);
  lines.push(`default_model = ${tomlString(config.default_model)}`);
  appendTomlString(lines, "base_url", config.api_base_url);
  appendTomlString(lines, "organization_id", config.organization_id);
  appendTomlString(lines, "openai_project_id", config.openai_project_id);
  lines.push(`validated_at = ${tomlString(config.validated_at)}`);

  return `${lines.join("\n")}\n`;
}
