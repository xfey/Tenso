import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { createProjectId, createIdempotencyKey } from "@tutti/shared/ids";
import { Value } from "@sinclair/typebox/value";
import {
  CollaborationLifecycleCommandSchema,
  type CollaborationLifecycleCommand,
} from "@tutti/shared/schemas/internal";
import { openHostProjectStore } from "../store/index.js";
import { HostCollaborationLifecycle } from "./collaboration-lifecycle.js";
import { Phase5ControlPlane } from "./index.js";
import { WorkspaceEventBus } from "../server-shell/http/workspace-events.js";
const now = () => new Date("2026-10-12T00:00:00Z");
const command = (
  version = 1,
  state: "active" | "disabled" = "active",
): CollaborationLifecycleCommand => ({
  protocol_version: 1,
  operation_ref: createIdempotencyKey(),
  binding_ref: "binding_fixture",
  lifecycle_version: version,
  connection_state: state,
  action: "sync",
  valid_until: "2026-10-12T00:01:00.000Z",
});
it("waits for current Relay authority, persists platform pause across restart, and rejects revival", () => {
  const root = mkdtempSync(join(tmpdir(), "tenso-lifecycle-"));
  const options = {
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: new URL("../../migrations", import.meta.url).pathname,
  };
  let store = openHostProjectStore(options);
  try {
    const c = new HostCollaborationLifecycle(store, true, now);
    expect(c.canStartWork()).toBe(false);
    expect(c.handle(command()).kind).toBe("applied");
    expect(c.canStartWork()).toBe(true);
    expect(c.handle(command(2, "disabled")).kind).toBe("applied");
    expect(c.canStartWork()).toBe(false);
    store.close();
    store = openHostProjectStore(options);
    const fresh = new HostCollaborationLifecycle(store, true, now);
    expect(fresh.canStartWork()).toBe(false);
    expect(fresh.handle(command(2, "disabled")).kind).toBe("applied");
    expect(fresh.handle(command(1)).kind).toBe("stale");
    expect(fresh.handle(command(3)).kind).toBe("stale");
    expect(fresh.canStartWork()).toBe(false);
    for (const action of ["disconnect", "reconnect", "resume", "probe_or_cancel"])
      expect(Value.Check(CollaborationLifecycleCommandSchema, { ...command(), action })).toBe(
        false,
      );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it("gates new workflow/provider work before initial sync and after platform disconnect", async () => {
  const root = mkdtempSync(join(tmpdir(), "tenso-lifecycle-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: new URL("../../migrations", import.meta.url).pathname,
  });
  let resolutions = 0;
  const cp = new Phase5ControlPlane({
    store,
    events: new WorkspaceEventBus(),
    projectSurface: "feishu",
    now,
    resolveWorkflowRunner: () => {
      resolutions++;
      return { kind: "not_configured" };
    },
  });
  try {
    expect(() => cp.startTaskCompile({})).toThrow("collaboration_paused");
    expect(cp.runSchedulerNow().disposition.kind).toBe("nothing_to_run");
    cp.handleCollaborationLifecycle(command());
    cp.handleCollaborationLifecycle(command(2, "disabled"));
    expect(() => cp.startTaskCompile({})).toThrow("collaboration_paused");
    expect(resolutions).toBe(0);
  } finally {
    await cp.dispose();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
