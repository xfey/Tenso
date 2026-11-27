import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { TuttiApiError, type QueryInvalidationHint } from "@tutti/api-client";
import { createRelayProjectRef } from "@tutti/shared/ids";
import {
  createFeishuRequestDiagnostics,
  FeishuProjectOpenError,
  feishuProjectDiagnosticView,
} from "./feishu-diagnostics.js";
import {
  feishuProjectQueryKeys as keys,
  invalidateFeishuProjectQueries,
  invalidateFeishuProjectRoot,
} from "./feishu-project-events.js";

describe("supporting read diagnostics", () => {
  it.each(["skills_list", "skill_detail", "project_timeline"] as const)(
    "keeps %s distinct and does not leak raw errors",
    (stage) => {
      const diagnostics = createFeishuRequestDiagnostics();
      const error = new TuttiApiError({
        statusCode: 409,
        code: "conflict",
        retryable: false,
        message: "private body /Users/private",
        details: { reason_code: "host_read_surfaces_unsupported" },
      });
      const view = feishuProjectDiagnosticView(
        new FeishuProjectOpenError(stage, error, diagnostics),
        createFeishuRequestDiagnostics(),
      );
      expect(view).toMatchObject({
        ...diagnostics,
        stage,
        httpStatus: 409,
        reasonCode: "host_read_surfaces_unsupported",
      });
      expect(view.message).toContain("Update the project's local Tenso runtime");
      expect(JSON.stringify(view)).not.toContain("private");
    },
  );
  it.each([
    [413, "skill_read_limit_exceeded", "read limit"],
    [404, "not_found", "content is no longer available"],
    [404, "response_parse_error", "unexpected server response"],
    [503, "internal_error", "offline"],
    [403, "forbidden", "access could not be verified"],
  ] as const)("distinguishes HTTP %s / %s", (statusCode, code, text) => {
    const diagnostics = createFeishuRequestDiagnostics();
    const error = new TuttiApiError({ statusCode, code, retryable: false, message: "raw" });
    const view = feishuProjectDiagnosticView(
      new FeishuProjectOpenError("skill_detail", error, diagnostics),
      diagnostics,
    );
    expect(view.message).toContain(text);
    expect(view.message).not.toContain("no longer connected");
  });
});

describe("supporting read invalidation", () => {
  it("covers all audit dependencies once per event, ignores read-state and isolates projects", () => {
    const project = createRelayProjectRef();
    const other = createRelayProjectRef();
    const client = new QueryClient();
    for (const ref of [project, other]) {
      client.setQueryData(keys.timeline(ref), { items: [] });
      client.setQueryData(keys.skills(ref), { items: [] });
      client.setQueryData(keys.skillDetail(ref, "review"), {});
    }
    client.setQueryData(["workspace", project, "skills"], {});
    const hints: QueryInvalidationHint[] = [
      { kind: "worklist" },
      { kind: "clarification" },
      { kind: "viewer", path: "product.md" },
      { kind: "workspace" },
      { kind: "project_timeline" },
      { kind: "provider_usage" },
      { kind: "skills" },
    ];
    const spy = vi.spyOn(client, "invalidateQueries");
    invalidateFeishuProjectQueries(client, project, hints);
    expect(
      spy.mock.calls.filter(
        ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(keys.timeline(project)),
      ),
    ).toHaveLength(1);
    for (const key of [
      keys.timeline(project),
      keys.skills(project),
      keys.skillDetail(project, "review"),
    ])
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(keys.timeline(other))?.isInvalidated).toBe(false);
    expect(client.getQueryState(["workspace", project, "skills"])?.isInvalidated).toBe(false);
    spy.mockClear();
    invalidateFeishuProjectQueries(client, project, [{ kind: "read_state" }]);
    expect(spy).not.toHaveBeenCalled();
    invalidateFeishuProjectRoot(client, other);
    expect(client.getQueryState(keys.skills(other))?.isInvalidated).toBe(true);
    spy.mockClear();
    invalidateFeishuProjectQueries(client, project, [
      { kind: "all" },
      { kind: "skills" },
      { kind: "viewer" },
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: keys.root(project) });
    client.clear();
  });
});
