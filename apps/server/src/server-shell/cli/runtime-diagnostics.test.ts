import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { createProjectId, createWorkflowInvocationRef } from "@tutti/shared/ids";
import { openHostProjectStore } from "../../store/index.js";
import { createRuntimeDiagnosticReporter } from "./runtime-diagnostics.js";

it("stores only bounded error facts, survives offline restart and removes only acknowledged reports", async () => {
  const root = mkdtempSync(join(tmpdir(), "tenso-diagnostic-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../../migrations", import.meta.url)),
  });
  let time = new Date("2026-10-20T00:00:00Z");
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation((reports: { diagnostic_ref: string }[]) =>
      Promise.resolve(reports.map((r) => r.diagnostic_ref)),
    );
  let reporter = createRuntimeDiagnosticReporter({ db: store.db, send, now: () => time });
  try {
    await reporter.flush();
    expect(send).not.toHaveBeenCalled();
    reporter.capture("control-plane", { stage: "started", prompt: "private" });
    expect(store.db.prepare("SELECT count(*) n FROM runtime_diagnostic_outbox").get()).toEqual({
      n: 0,
    });
    reporter.capture("control-plane", {
      error_name: "ProviderError",
      error_code: "turn_failed",
      workflow_ref: createWorkflowInvocationRef(),
      prompt: "private document",
      api_key: "sk-private",
      error_details: {
        turn_error_http_status: 400,
        turn_error_code: "invalid_request_error",
        turn_error_message: "private error",
        agent_message_excerpt: "private reply",
      },
    });
    const rows = store.db.prepare("SELECT * FROM runtime_diagnostic_outbox").all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("private");
    await reporter.flush();
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(1);
    await reporter.close();
    reporter = createRuntimeDiagnosticReporter({ db: store.db, send, now: () => time });
    time = new Date(time.getTime() + 60_000);
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.db.prepare("SELECT count(*) n FROM runtime_diagnostic_outbox").get()).toEqual({
      n: 0,
    });
  } finally {
    await reporter.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("backs off on diagnostic database failure without rejecting flush or shutdown", async () => {
  const root = mkdtempSync(join(tmpdir(), "tenso-diagnostic-storage-"));
  const store = openHostProjectStore({
    localStoreRoot: root,
    projectId: createProjectId(),
    migrationsDirectory: fileURLToPath(new URL("../../../migrations", import.meta.url)),
  });
  let time = new Date("2026-10-20T00:00:00Z");
  const send = vi.fn((reports: { diagnostic_ref: string }[]) =>
    Promise.resolve(reports.map((r) => r.diagnostic_ref)),
  );
  const reporter = createRuntimeDiagnosticReporter({ db: store.db, send, now: () => time });
  try {
    reporter.capture("control-plane", { error_code: "turn_failed" });
    store.db.exec(
      "CREATE TRIGGER fail_prune BEFORE DELETE ON runtime_diagnostic_outbox BEGIN SELECT RAISE(ABORT,'storage unavailable'); END",
    );
    time = new Date(time.getTime() + 31 * 86400_000);
    await expect(reporter.flush()).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    store.db.exec("DROP TRIGGER fail_prune");
    reporter.capture("control-plane", { error_code: "turn_failed" });
    time = new Date(time.getTime() + 60_000);
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.db.prepare("SELECT * FROM runtime_diagnostic_outbox").all()).toHaveLength(0);
    await expect(reporter.close()).resolves.toBeUndefined();
  } finally {
    await reporter.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
