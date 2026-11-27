import { describe, expect, it } from "vitest";
import type { LocalConsoleProject } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { groupStudioProjects, mergeStudioProjects } from "./project-studio.js";

const account = [
  {
    relayProjectRef: "rprj_test" as RelayProjectRef,
    displayName: "Design",
    surface: "feishu" as const,
    hostStatus: "online" as const,
    membershipLabel: "Owner",
    lastOpenedLabel: "",
    canOpen: false,
  },
];
const local: LocalConsoleProject = {
  project_id: "prj_TEST",
  surface_profile: { version: 1, kind: "feishu" },
  display_name: "Design",
  workspace_path: "/fixture/design",
  status: "stopped",
  provider_status: "managed",
  relay_project_ref: account[0]!.relayProjectRef,
  relay_origin: "https://tenso.work",
};
describe("Studio project facets", () => {
  it("keeps native-only projects out of account scope and healthy Feishu projects visible", () => {
    const rows = mergeStudioProjects(
      account,
      [local, { ...local, project_id: "prj_ONLY", relay_project_ref: "other" }],
      "https://tenso.work",
    );
    const joined = groupStudioProjects(rows, "account", "");
    expect(joined.available.map((row) => row.key)).toEqual(["account:rprj_test"]);
    expect(joined.unavailable).toEqual([]);
    expect(groupStudioProjects(rows, "computer", "").unavailable).toHaveLength(2);
  });
  it("partitions account Hosts independently from stopped native projects", () => {
    const accountRows = [
      {
        ...account[0]!,
        relayProjectRef: "rprj_OFF" as RelayProjectRef,
        hostStatus: "offline" as const,
      },
      account[0]!,
      {
        ...account[0]!,
        relayProjectRef: "rprj_UNKNOWN" as RelayProjectRef,
        hostStatus: "unknown" as const,
      },
      { ...account[0]!, relayProjectRef: "rprj_LAST" as RelayProjectRef, displayName: "Last" },
    ];
    const rows = mergeStudioProjects(
      accountRows,
      [{ ...local, relay_project_ref: "rprj_OFF" }],
      "https://tenso.work",
    );
    const grouped = groupStudioProjects(rows, "account", "");
    expect(grouped.available.map((row) => row.key)).toEqual([
      "account:rprj_test",
      "account:rprj_LAST",
    ]);
    expect(grouped.unavailable.map((row) => row.key)).toEqual([
      "account:rprj_OFF",
      "account:rprj_UNKNOWN",
    ]);
    expect(groupStudioProjects(rows, "computer", "").available).toEqual([]);
    expect(groupStudioProjects(rows, "computer", "").unavailable[0]?.local?.status).toBe("stopped");
    expect(groupStudioProjects(rows, "account", " laST ").available).toHaveLength(1);
    expect(groupStudioProjects(rows, "account", "missing")).toEqual({
      available: [],
      unavailable: [],
    });
  });
  it("puts running native projects ahead across surfaces using native activity order", () => {
    const rows = mergeStudioProjects(
      [],
      [
        {
          ...local,
          project_id: "prj_STOP",
          display_name: "Stopped",
          activity_at: "2026-09-18T12:00:00Z",
        },
        {
          ...local,
          project_id: "prj_WEB",
          display_name: "Workspace",
          status: "online",
          surface_profile: { version: 1, kind: "standalone" },
          activity_at: "2026-09-18T10:00:00Z",
        },
        {
          ...local,
          project_id: "prj_CHAT",
          display_name: "Feishu",
          status: "online",
          activity_at: "2026-09-18T11:00:00Z",
        },
        {
          ...local,
          project_id: "prj_RECONNECT",
          display_name: "Reconnecting",
          status: "reconnecting",
        },
      ],
      "https://tenso.work",
    );
    const grouped = groupStudioProjects(rows, "computer", "");
    expect(grouped.available.map((row) => row.title)).toEqual([
      "Feishu",
      "Workspace",
      "Reconnecting",
    ]);
    expect(grouped.unavailable.map((row) => row.title)).toEqual(["Stopped"]);
    expect(groupStudioProjects(rows, "computer", "stop").unavailable).toHaveLength(1);
  });
  it("continues to exclude structurally invalid native entries", () => {
    for (const status of ["workspace-missing", "workspace-replaced", "invalid"] as const) {
      const rows = mergeStudioProjects(account, [{ ...local, status }], "https://tenso.work");
      expect(groupStudioProjects(rows, "computer", "").available).toEqual([]);
      expect(groupStudioProjects(rows, "account", "").available).toHaveLength(1);
    }
  });
  it("merges only exact origin/ref/surface and leaves account host status untouched", () => {
    const merged = mergeStudioProjects(account, [local], "https://tenso.work");
    expect(merged).toHaveLength(1);
    expect(merged[0]?.local?.status).toBe("stopped");
    expect(merged[0]?.account?.hostStatus).toBe("online");
    expect(merged[0]?.account?.canOpen).toBe(false);
    expect(mergeStudioProjects(account, [], "https://tenso.work")[0]?.local).toBeUndefined();
    expect(account[0]).not.toHaveProperty("local");
  });
  it("never merges by name or assigns an arbitrary local copy", () => {
    for (const changed of [
      { relay_origin: "https://other.test" },
      { relay_project_ref: "other" },
      { surface_profile: { kind: "standalone" as const } },
      { relay_origin: undefined },
    ]) {
      const candidate = { ...local, ...changed } as LocalConsoleProject;
      const result = mergeStudioProjects(account, [candidate], "https://tenso.work");
      expect(result).toHaveLength(2);
      expect(result[0]?.local).toBeUndefined();
      expect(result[1]?.account).toBeUndefined();
    }
    const ambiguous = mergeStudioProjects(
      account,
      [local, { ...local, project_id: "prj_OTHER" }],
      "https://tenso.work",
    );
    expect(ambiguous).toHaveLength(3);
    expect(ambiguous[0]?.local).toBeUndefined();
  });
});
