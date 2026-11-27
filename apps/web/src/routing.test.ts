import { describe, expect, it } from "vitest";

import { createRelayProjectRef, relayProjectRouteSegment } from "@tutti/shared/ids";

import { parseAppRoute, routeDocumentTitle } from "./routing.js";

describe("web routing", () => {
  it("supports secondary account panels without replacing workspace open intents", () => {
    expect(parseAppRoute("/account")).toEqual({ kind: "managed_account" });
    for (const panel of ["credits", "account", "settings"]) {
      expect(parseAppRoute("/projects", `?panel=${panel}`)).toEqual({
        kind: "project_center",
        panel,
      });
    }
    for (const query of ["?panel=project", "?panel=credits&panel=account", "?panel=payment"]) {
      expect(parseAppRoute("/projects", query)).toEqual({ kind: "project_center" });
    }
    const ref = createRelayProjectRef();
    expect(parseAppRoute("/projects", `?open=${ref}&panel=credits`)).toEqual({
      kind: "project_open",
      relayProjectRef: ref,
    });
  });
  it("keeps group entries separate from project, document and browser intents", () => {
    const entry = `fe_entry_${"a".repeat(32)}`;
    expect(parseAppRoute("/feishu", `?entry=${entry}`)).toEqual({
      kind: "feishu_connection",
      entryRef: entry,
    });
    expect(parseAppRoute("/feishu", `?entry=${entry}&lk_jump_to_browser=true`)).toEqual({
      kind: "feishu_connection",
      entryRef: entry,
    });
    for (const query of [
      `?entry=bad`,
      `?entry=${entry}&entry=${entry}`,
      `?entry=${entry}&project=${createRelayProjectRef()}`,
      `?entry=${entry}&access_request=test`,
      `?entry=${entry}&lk_jump_to_browser=false`,
      `?entry=${entry}&lk_jump_to_browser=true&lk_jump_to_browser=true`,
      `?entry=${entry}&lk_jump_to_browser=true&view=artifacts`,
      `?entry=${entry}&lk_jump_to_browser=true&authorize=docx`,
    ])
      expect(parseAppRoute("/feishu", query)).toEqual({
        kind: "feishu_connection",
        entryRef: null,
      });
  });
  it("parses Project Center, join, and workspace routes", () => {
    const relayProjectRef = createRelayProjectRef();
    const routeSegment = relayProjectRouteSegment(relayProjectRef);

    expect(parseAppRoute("/")).toEqual({ kind: "home" });
    expect(parseAppRoute("/projects")).toEqual({ kind: "project_center" });
    expect(parseAppRoute("/console")).toEqual({ kind: "local_console" });
    expect(parseAppRoute("/account/local-console")).toEqual({
      kind: "local_console_account_gate",
    });
    expect(parseAppRoute("/account/managed-project")).toEqual({ kind: "managed_project_consent" });
    expect(routeDocumentTitle({ kind: "managed_project_consent" })).toBe("Tenso");
    expect(parseAppRoute("/join/visible-token")).toEqual({
      kind: "join",
      joinToken: "visible-token",
    });
    expect(parseAppRoute("/feishu", `?project=${routeSegment}`)).toEqual({
      kind: "feishu_project",
      relayProjectRef,
    });
    expect(parseAppRoute(`/feishu/projects/${routeSegment}`)).toEqual({
      kind: "legacy_feishu_project",
      relayProjectRef,
    });
    expect(parseAppRoute("/feishu", "?project=not-a-project")).toEqual({
      kind: "project_center",
    });
    expect(parseAppRoute("/setup")).toEqual({ kind: "setup" });
    expect(parseAppRoute("/projects", `?open=${routeSegment}`)).toEqual({
      kind: "project_open",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/workspace`)).toEqual({
      kind: "workspace",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/worklist`)).toEqual({
      kind: "worklist",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/references`)).toEqual({
      kind: "references",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/artifacts`)).toEqual({
      kind: "artifacts",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/skills`)).toEqual({
      kind: "skills",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/timeline`)).toEqual({
      kind: "timeline",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${routeSegment}/settings`)).toEqual({
      kind: "settings",
      relayProjectRef,
    });
    expect(parseAppRoute(`/projects/${relayProjectRef}/settings`)).toEqual({
      kind: "settings",
      relayProjectRef,
    });
    expect(parseAppRoute("/projects/not-a-project/workspace")).toEqual({
      kind: "project_center",
    });
  });

  it("maps product routes to user-facing browser titles", () => {
    expect(routeDocumentTitle({ kind: "home" })).toBe("Tenso");
    expect(routeDocumentTitle({ kind: "project_center" })).toBe("Projects | Tenso");
    expect(
      routeDocumentTitle({ kind: "project_open", relayProjectRef: createRelayProjectRef() }),
    ).toBe("Projects | Tenso");
    expect(routeDocumentTitle({ kind: "local_console" })).toBe("Projects | Tenso");
    expect(routeDocumentTitle({ kind: "local_console_account_gate" })).toBe("Tenso");
    expect(routeDocumentTitle({ kind: "setup" }, "Not configured yet")).toBe(
      "Project Setup | Tenso",
    );
  });

  it("uses only the loaded project display name for Join and Workspace titles", () => {
    const relayProjectRef = createRelayProjectRef();
    const workspaceRoutes = [
      { kind: "workspace", relayProjectRef },
      { kind: "worklist", relayProjectRef },
      { kind: "references", relayProjectRef },
      { kind: "artifacts", relayProjectRef },
      { kind: "skills", relayProjectRef },
      { kind: "timeline", relayProjectRef },
      { kind: "settings", relayProjectRef },
    ] as const;

    expect(routeDocumentTitle({ kind: "join", joinToken: "private-token" })).toBe(
      "Join a project | Tenso",
    );
    expect(
      routeDocumentTitle({ kind: "feishu_project", relayProjectRef: createRelayProjectRef() }),
    ).toBe("Feishu project | Tenso");
    expect(
      routeDocumentTitle({
        kind: "legacy_feishu_project",
        relayProjectRef: createRelayProjectRef(),
      }),
    ).toBe("Feishu project | Tenso");
    expect(
      routeDocumentTitle({ kind: "join", joinToken: "private-token" }, "  Launch Room  "),
    ).toBe("Join Launch Room | Tenso");
    expect(routeDocumentTitle({ kind: "join", joinToken: "private-token" }, "   ")).toBe(
      "Join a project | Tenso",
    );

    for (const route of workspaceRoutes) {
      expect(routeDocumentTitle(route)).toBe("Workspace | Tenso");
      expect(routeDocumentTitle(route, "Launch Room")).toBe("Launch Room | Tenso");
      expect(routeDocumentTitle(route, "   ")).toBe("Workspace | Tenso");
    }
  });
});
