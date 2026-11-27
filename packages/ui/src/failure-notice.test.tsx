// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  FailureLocaleContext,
  FailureAccessContext,
  FailureNotice,
  TaskResultCard,
  WorklistPagePanel,
} from "./index.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("offers balance inspection only to the managed project owner without claiming gateway quota means empty credit", async () => {
  const element = document.createElement("div"),
    root = createRoot(element),
    open = vi.fn();
  const render = (canManage: boolean, access: "managed" | "byok") =>
    root.render(
      <FailureAccessContext.Provider value={{ canManage, access, onOpenCredits: open }}>
        <FailureNotice
          failure={{ code: "provider_quota_or_billing_required", phase: "executing" }}
        />
      </FailureAccessContext.Provider>,
    );
  await act(() => Promise.resolve(render(false, "managed")));
  expect(element.textContent).toContain("Ask the project owner");
  expect(element.textContent).not.toContain("View Credits");
  await act(() => Promise.resolve(render(true, "byok")));
  expect(element.textContent).not.toContain("View Credits");
  await act(() => Promise.resolve(render(true, "managed")));
  expect(element.textContent).toContain("If credit remains available");
  expect(open).not.toHaveBeenCalled();
  await act(() => {
    (element.querySelector("button") as HTMLButtonElement).click();
    return Promise.resolve();
  });
  expect(open).toHaveBeenCalledTimes(1);
  await act(() => Promise.resolve(root.unmount()));
});

it("shows an actionable failure in both surfaces without translating or invoking the task", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const retry = vi.fn();
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(navigator, "clipboard", "get").mockReturnValue({
    writeText: copy,
  } as unknown as Clipboard);
  const diagnosis = "Provider output rejected. (codex_app_server_output_parse_failed)";
  const render = (locale: "en" | "zh-Hans") =>
    root.render(
      <FailureLocaleContext.Provider value={locale}>
        <TaskResultCard
          status="failed"
          title="Task failed"
          taskId="task_fixture"
          taskTitle="Build a page"
          summary={diagnosis}
          failure={{ code: "provider_output_invalid", phase: "finalizing" }}
          diagnosticId="act_fixture"
          retryState="retryable"
          onRetry={retry}
        />
        <WorklistPagePanel
          modules={[
            {
              label: "Tasks",
              rows: [{ id: "task_fixture", title: "Build a page", status: "failed" }],
            },
          ]}
          taskCount={1}
          detail={{
            taskId: "task_fixture",
            title: "Build a page",
            status: "failed",
            summary: "",
            contractRows: [],
            resultRows: [],
            runResults: [],
            failure: {
              failure: { code: "provider_output_invalid", phase: "finalizing" },
              originalSummary: diagnosis,
            },
          }}
        />
      </FailureLocaleContext.Provider>,
    );
  await act(() => Promise.resolve(render("zh-Hans")));
  expect(element.querySelectorAll(".failure-notice")).toHaveLength(2);
  expect(element.textContent).toContain("整理结果");
  expect(element.querySelector("details")?.open).toBe(false);
  expect(retry).not.toHaveBeenCalled();
  await act(() => {
    (element.querySelector(".failure-notice-details button") as HTMLButtonElement).click();
    return Promise.resolve();
  });
  expect(copy).toHaveBeenCalledWith(expect.stringContaining(diagnosis));
  expect(copy.mock.calls[0]?.[0]).not.toContain("整理结果");
  await act(() => Promise.resolve(render("en")));
  expect(element.textContent).toContain("Preparing the result");
  expect(retry).not.toHaveBeenCalled();
  await act(() => {
    (element.querySelector(".task-retry-action") as HTMLButtonElement).click();
    return Promise.resolve();
  });
  expect(retry).toHaveBeenCalledTimes(1);
  await act(() => Promise.resolve(root.unmount()));
});

it("updates an existing notification's copy and diagnostics without invoking any action", async () => {
  const { NoticeToast } = await import("./index.js");
  const element = document.createElement("div");
  const root = createRoot(element);
  const dismiss = vi.fn();
  const render = (locale: "en" | "zh-Hans") =>
    root.render(
      <FailureLocaleContext.Provider value={locale}>
        <NoticeToast
          tone="error"
          title="Upload failed"
          titleCopy={{ source: "Upload failed" }}
          failure={{
            facts: { code: "upload_too_large", diagnosticId: "request_fixture" },
            context: "upload",
          }}
          persistent
          onDismiss={dismiss}
        />
      </FailureLocaleContext.Provider>,
    );
  await act(() => Promise.resolve(render("en")));
  const notice = element.querySelector("article");
  expect(element.textContent).toContain("Upload failed");
  await act(() => Promise.resolve(render("zh-Hans")));
  expect(element.querySelector("article")).toBe(notice);
  expect(element.textContent).toContain("上传失败");
  expect(element.textContent).toContain("request_fixture");
  expect(element.querySelector("details")?.open).toBe(false);
  expect(dismiss).not.toHaveBeenCalled();
  await act(() => Promise.resolve(root.unmount()));
});
