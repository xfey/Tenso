import { createTaskId } from "@tutti/shared/ids";
import type { TaskResultRef } from "@tutti/shared/schemas/api";
import { describe, expect, it } from "vitest";
import { platformTaskResultText } from "./task-result-text.js";

function result(overrides: Partial<TaskResultRef> = {}): TaskResultRef {
  return {
    kind: "task_result",
    status: "completed",
    title: "Task completed",
    task_id: createTaskId(),
    task_title: "Build the registration page",
    result_key: "task-result:fixture",
    summary: "Layout and validation checks passed.",
    module_name: "Website",
    ...overrides,
  };
}

describe("platform task result text", () => {
  it("selects the user-facing result without repeating technical summary or navigation", () => {
    const value = result({
      final_note: "The form is ready. Email delivery still needs configuration.",
    });
    const before = structuredClone(value);
    expect(platformTaskResultText(value)).toBe(
      "Task completed\n\nBuild the registration page\n\nThe form is ready. Email delivery still needs configuration.",
    );
    expect(value).toEqual(before);
  });

  it.each([undefined, "", "  "])("falls back to the result summary for final note %s", (note) => {
    expect(platformTaskResultText(result(note === undefined ? {} : { final_note: note }))).toBe(
      "Task completed\n\nBuild the registration page\n\nLayout and validation checks passed.",
    );
  });

  it("keeps failure context without promising retry or treating a note as success", () => {
    expect(
      platformTaskResultText(
        result({
          status: "failed",
          final_note: "The form is ready.",
          summary: "Provider timed out. Deployment outcome is unknown.",
        }),
      ),
    ).toBe(
      "Task failed\n\nBuild the registration page\n\nProvider timed out. Deployment outcome is unknown.",
    );
  });

  it("retains bounded deliverable names and a count without leaking paths", () => {
    const files = Array.from({ length: 5 }, (_, index) => ({
      name: `Guide ${index + 1}.md`,
      path: `docs/reference/private/${index}.md`,
      size_bytes: 100,
    }));
    const text = platformTaskResultText(result({ generated_files: files }));
    expect(text).toContain("Files: Guide 1.md, Guide 2.md, Guide 3.md (+2)");
    expect(text).not.toContain("docs/reference");
  });

  it("bounds Unicode without splitting characters and marks omitted content", () => {
    const text = platformTaskResultText(
      result({
        task_title: "😀".repeat(300),
        final_note: "😀".repeat(3_000),
        generated_files: Array.from({ length: 8 }, (_, index) => ({
          path: `docs/reference/${index}.md`,
          name: "😀".repeat(200),
          size_bytes: 1,
        })),
      }),
    )!;
    expect([...text].length).toBeLessThan(2_400);
    expect(text).toContain("…");
    expect(text.isWellFormed()).toBe(true);
    expect(text).toContain("(+5)");
  });

  it("leaves malformed or legacy refs on the existing fallback path", () => {
    expect(platformTaskResultText({ status: "completed" })).toBeUndefined();
    expect(platformTaskResultText(null)).toBeUndefined();
  });
});
