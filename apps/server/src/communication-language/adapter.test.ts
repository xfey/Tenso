import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createActivityRef, createWorkflowInvocationRef } from "@tutti/shared/ids";
import { describe, expect, it, vi } from "vitest";
vi.mock("../providers/openai/app-server/read-only-procedure.js", () => ({
  runCodexAppServerReadOnlyProcedure: vi.fn(),
}));
import { runCodexAppServerReadOnlyProcedure } from "../providers/openai/app-server/read-only-procedure.js";
import { createOpenAiProcedureWorkflowRunner } from "../control-plane/workflows/openai.js";
import { createLanguageContext } from "./index.js";

const chinese = { locale: "zh-Hans", preference: "auto" as const };
const language = createLanguageContext({ scope: "workflow", inherited: chinese, pinned: true });
const selection = { ...chinese, basis: "inherited" as const, evidence_index: null };
const business = {
  result: {
    decision: "ready",
    scratchpad_snapshot: {
      topic: "欢迎文件",
      background_summary: "生成英文欢迎文件。",
      current_consensus: [],
      open_questions: [],
      task_changes: ["创建文件"],
    },
  },
};
const context = () => ({
  workflow_ref: createWorkflowInvocationRef(),
  activity_ref: createActivityRef(),
});

describe("language-aware production adapters", () => {
  it("requires and unwraps the SDK envelope without polluting business input or output", async () => {
    const create = vi.fn(() =>
      Promise.resolve({
        output_text: JSON.stringify({ communication_language: selection, output: business }),
      }),
    );
    const runner = createOpenAiProcedureWorkflowRunner({
      config: { default_model: "fixture" },
      client: { responses: { create } },
    });
    const output = await runner.runScratchpadRefresh(
      {
        communication_language: { ...language, scope: "scratchpad", pinned: false },
        messages: [],
        worklist: { modules: [] },
      },
      context(),
    );
    expect(output).toEqual({ ...business.result, communication_language: selection });
    const call = create.mock.calls[0] as unknown as [
      { instructions: string; text: { format: { schema: { required: string[] } } } },
    ];
    expect(call[0].text.format.schema.required).toEqual(["communication_language", "output"]);
    expect(call[0].instructions).toContain('"locale": "zh-Hans"');
    expect(call[0].instructions).not.toContain('"communication_language": {');
  });

  it("rejects a schema-valid but ungrounded language switch", async () => {
    const runner = createOpenAiProcedureWorkflowRunner({
      config: { default_model: "fixture" },
      client: {
        responses: {
          create: () =>
            Promise.resolve({
              output_text: JSON.stringify({
                communication_language: { ...selection, locale: "en" },
                output: business,
              }),
            }),
        },
      },
    });
    await expect(
      runner.runScratchpadRefresh(
        { communication_language: language, messages: [], worklist: { modules: [] } },
        context(),
      ),
    ).rejects.toMatchObject({
      reason: "provider_invalid_response",
      invalidResponseKind: "schema_invalid",
    });
  });

  it("wraps Task Compile but leaves Reference schema and read permissions unchanged", async () => {
    const root = mkdtempSync(join(tmpdir(), "tutti-language-adapter-"));
    const invoke = vi.mocked(runCodexAppServerReadOnlyProcedure);
    const result = (output: unknown) => ({
      output,
      thread_id: "fixture",
      model: "fixture",
      turn_status: "completed" as const,
      notification_count: 1,
      agent_message_event_count: 1,
      server_request_methods: [],
      git_status_unchanged: true as const,
      stderr_had_output: false,
      stderr_excerpt: "",
    });
    try {
      const runner = createOpenAiProcedureWorkflowRunner({
        config: { default_model: "fixture" },
        client: { responses: { create: () => Promise.reject(new Error("not SDK")) } },
        readOnlyAppServer: { apiKey: "fixture", workspaceRoot: root },
      });
      const output = {
        communication_language: selection,
        output: {
          result: {
            clarification_request_payload: { summary: "需要确认", request: "要选择哪种方案？" },
          },
        },
      };
      invoke.mockResolvedValueOnce(result(output));
      expect(
        await runner.runTaskCompile({
          communication_language: language,
          workflow_ref: createWorkflowInvocationRef(),
          scratchpad: business.result.scratchpad_snapshot,
          source_messages: [],
          worklist: { modules: [] },
        }),
      ).toMatchObject({
        communication_language: selection,
        decision: "needs_human",
        clarification_request_payload: { summary: "需要确认" },
      });
      const compile = invoke.mock.calls.at(-1)![0];
      expect(compile.outputSchema).toMatchObject({
        required: ["communication_language", "output"],
      });
      expect(compile.validateOutput(output)).toBe(true);
      expect(
        compile.validateOutput({
          ...output,
          communication_language: { ...selection, locale: "en" },
        }),
      ).toBe(false);
      expect(compile.skillSelectionName).toBe("task_compile");
      expect(compile.networkAccess).toBe(false);
      writeFileSync(join(root, "source.txt"), "An English document. Keep original text.");
      invoke.mockResolvedValueOnce(
        result({ result: { summarized: { summary: "英文参考资料。" } } }),
      );
      const summary = await runner.runReferenceFileSummary?.({
        ...context(),
        communication_language: { ...language, scope: "summary", pinned: false },
        file: {
          path: "source.txt",
          name: "source.txt",
          category: "file",
          size_bytes: 46,
          blob_oid: "a".repeat(40),
        },
      });
      expect(summary).toMatchObject({ decision: "summarized", summary: "英文参考资料。" });
      const reference = invoke.mock.calls.at(-1)![0];
      expect(reference.prompt).toContain('"scope": "summary"');
      expect(reference.outputSchema).toMatchObject({ required: ["result"] });
      expect(reference).toMatchObject({
        skillSelectionName: "reference_summary_refresh",
        networkAccess: false,
        requireFileToolUse: true,
        webSearchMode: "disabled",
      });
      expect(reference.readablePaths).toEqual([reference.appServerCwd]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      invoke.mockReset();
    }
  });
});
