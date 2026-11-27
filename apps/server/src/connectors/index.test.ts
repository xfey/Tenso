import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readConnectors,
  setConnector,
  officialConnectorOverrides,
  assertOfficialConnectorConfiguration,
} from "./index.js";

describe("official project connectors", () => {
  it("rejects inherited MCP configuration before thread startup", () => {
    expect(() =>
      assertOfficialConnectorConfiguration(
        { config: { mcp_servers: { custom: { command: "/usr/bin/false" } } } },
        {},
      ),
    ).toThrow("Connector settings are unavailable");
    expect(() =>
      assertOfficialConnectorConfiguration(
        { config: { mcp_servers: { openai_docs: { url: "https://developers.openai.com/mcp" } } } },
        { networkAccess: false },
      ),
    ).toThrow();
    expect(() => assertOfficialConnectorConfiguration({ config: {} }, {})).not.toThrow();
    expect(() => assertOfficialConnectorConfiguration(null, {})).toThrow();
  });
  it("persists enablement, rejects stale writes and isolates project/network scope", () => {
    const root = mkdtempSync(join(tmpdir(), "tenso-connectors-")),
      skills = join(root, "skills");
    try {
      mkdirSync(join(root, "second"));
      const initial = readConnectors(skills, true);
      expect(initial.items.every((x) => !x.enabled)).toBe(true);
      expect(
        setConnector(skills, {
          id: "openai_docs",
          enabled: true,
          expected_revision: initial.revision,
        }),
      ).toEqual({ kind: "updated" });
      expect(
        setConnector(skills, {
          id: "cloudflare_docs",
          enabled: true,
          expected_revision: initial.revision,
        }),
      ).toEqual({ kind: "state_changed" });
      expect(readConnectors(skills, false)).toMatchObject({
        can_manage: false,
        items: [
          { id: "openai_docs", enabled: true },
          { id: "cloudflare_docs", enabled: false },
        ],
      });
      expect(officialConnectorOverrides({ userSkillsRoot: skills })[0]?.value).toContain(
        "https://developers.openai.com/mcp",
      );
      expect(officialConnectorOverrides({ userSkillsRoot: skills, networkAccess: false })).toEqual([
        { key: "mcp_servers", value: "{  }" },
        { key: "features.plugins", value: "false" },
      ]);
      expect(
        officialConnectorOverrides({ userSkillsRoot: join(root, "second", "skills") }),
      ).toEqual([
        { key: "mcp_servers", value: "{  }" },
        { key: "features.plugins", value: "false" },
      ]);
      setConnector(skills, {
        id: "openai_docs",
        enabled: false,
        expected_revision: readConnectors(skills, true).revision,
      });
      expect(readConnectors(skills, true).revision).toBe(initial.revision);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("rejects symlink state and uncurated server IDs without reading their contents", () => {
    const root = mkdtempSync(join(tmpdir(), "tenso-connectors-")),
      skills = join(root, "skills");
    try {
      writeFileSync(join(root, "outside"), '["openai_docs"]');
      symlinkSync(join(root, "outside"), join(root, "connectors.json"));
      expect(() => readConnectors(skills, true)).toThrow("Connector settings are unavailable");
      rmSync(join(root, "connectors.json"));
      writeFileSync(join(root, "connectors.json"), '["custom_server"]');
      expect(() => readConnectors(skills, true)).toThrow("Connector settings are unavailable");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
