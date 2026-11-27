import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type {
  GetConnectorsResponse,
  OfficialConnectorId,
  SetConnectorPayload,
} from "@tutti/shared/schemas/api";

const catalog = [
  {
    id: "openai_docs",
    name: "OpenAI",
    publisher: "OpenAI",
    description: "Search official API and Codex documentation.",
    website: "https://developers.openai.com",
    url: "https://developers.openai.com/mcp",
    tools: [
      "list_openai_docs",
      "search_openai_docs",
      "fetch_openai_doc",
      "list_api_endpoints",
      "get_openapi_spec",
    ],
  },
  {
    id: "cloudflare_docs",
    name: "Cloudflare",
    publisher: "Cloudflare",
    description: "Search official Workers, Pages and platform documentation.",
    website: "https://developers.cloudflare.com",
    url: "https://docs.mcp.cloudflare.com/mcp",
    tools: ["search_cloudflare_documentation"],
  },
] as const;
export class ConnectorStateError extends Error {
  readonly code = "connector_state_unavailable";
  readonly statusCode = 503;
  constructor() {
    super("Connector settings are unavailable");
  }
}
function pathFor(skillsRoot: string) {
  const parent = dirname(skillsRoot);
  if (!lstatSync(parent).isDirectory() || lstatSync(parent).isSymbolicLink())
    throw new ConnectorStateError();
  return join(parent, "connectors.json");
}
function readEnabled(skillsRoot: string): OfficialConnectorId[] {
  if (!existsSync(dirname(skillsRoot))) return [];
  const path = pathFor(skillsRoot);
  const link = lstatSync(path, { throwIfNoEntry: false });
  if (!link) return [];
  if (link.isSymbolicLink()) throw new ConnectorStateError();
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 8192) throw new ConnectorStateError();
    const value: unknown = JSON.parse(readFileSync(fd, "utf8"));
    if (
      !Array.isArray(value) ||
      value.length > catalog.length ||
      !value.every((id) => catalog.some((item) => item.id === id))
    )
      throw new ConnectorStateError();
    return [...new Set(value as OfficialConnectorId[])].sort();
  } catch {
    throw new ConnectorStateError();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
export function readConnectors(skillsRoot: string, canManage: boolean): GetConnectorsResponse {
  const enabled = readEnabled(skillsRoot);
  return {
    revision: createHash("sha256").update(JSON.stringify(enabled)).digest("hex"),
    can_manage: canManage,
    items: catalog.map(({ id, name, publisher, description, website }) => ({
      id,
      name,
      publisher,
      description,
      website,
      enabled: enabled.includes(id),
    })),
  };
}
export function setConnector(
  skillsRoot: string,
  input: SetConnectorPayload,
): { kind: "updated" | "state_changed" } {
  if (!catalog.some((item) => item.id === input.id) || typeof input.enabled !== "boolean")
    throw new ConnectorStateError();
  const current = readConnectors(skillsRoot, true);
  if (current.revision !== input.expected_revision) return { kind: "state_changed" };
  const enabled = current.items
    .filter((item) => (item.id === input.id ? input.enabled : item.enabled))
    .map((item) => item.id)
    .sort();
  const path = pathFor(skillsRoot),
    temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(enabled) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
  return { kind: "updated" };
}
/** CLI tables merge with other layers; verify the effective config before starting a thread. */
export function officialConnectorOverrides(options: {
  userSkillsRoot?: string;
  networkAccess?: boolean;
}) {
  const enabled =
    options.networkAccess === false || !options.userSkillsRoot
      ? []
      : readEnabled(options.userSkillsRoot);
  const entries = catalog
    .filter((item) => enabled.includes(item.id))
    .map(
      (item) =>
        `${item.id} = { url = ${JSON.stringify(item.url)}, enabled_tools = [${item.tools.map((tool) => JSON.stringify(tool)).join(", ")}], startup_timeout_sec = 60, tool_timeout_sec = 180 }`,
    );
  return [
    { key: "mcp_servers", value: `{ ${entries.join(", ")} }` },
    { key: "features.plugins", value: "false" },
  ];
}

/** Fail closed before thread startup: Codex must not launch inherited/custom MCP servers. */
export function assertOfficialConnectorConfiguration(
  value: unknown,
  options: { userSkillsRoot?: string; networkAccess?: boolean },
): void {
  const enabled =
    options.networkAccess === false || !options.userSkillsRoot
      ? []
      : readEnabled(options.userSkillsRoot);
  const config = (value as { config?: { mcp_servers?: unknown } } | null)?.config;
  if (!config) throw new ConnectorStateError();
  const servers = config.mcp_servers ?? {};
  if (!servers || typeof servers !== "object" || Array.isArray(servers))
    throw new ConnectorStateError();
  const entries = Object.entries(servers);
  if (entries.length !== enabled.length) throw new ConnectorStateError();
  for (const [id, value] of entries) {
    const official = catalog.find((item) => item.id === id && enabled.includes(item.id));
    const actual = value as Record<string, unknown>;
    if (
      !official ||
      !actual ||
      actual.url !== official.url ||
      actual.command != null ||
      actual.args != null ||
      actual.bearer_token_env_var != null ||
      actual.http_headers != null ||
      actual.env_http_headers != null ||
      actual.enabled === false ||
      !Array.isArray(actual.enabled_tools) ||
      actual.enabled_tools.length !== official.tools.length ||
      !official.tools.every((tool) => (actual.enabled_tools as unknown[]).includes(tool))
    )
      throw new ConnectorStateError();
  }
}
