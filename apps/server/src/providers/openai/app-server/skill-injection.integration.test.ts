import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, zstdDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { runCodexAppServerReadOnlyProcedure } from "./read-only-procedure.js";
import { runCodexAppServerWorkspaceWriteRun } from "./workspace-write-run.js";
import { resolveCodexAppServerSkillInputs } from "./skills.js";
import { isRecord } from "./runtime-helpers.js";

// Real pinned app-server, local fake Responses endpoint, fake credential.
// Assert the upstream request contains injected instructions, not just skill items.
describe("pinned Codex native skill injection", () => {
  it.each([
    "chat_assistant",
    "workspace_write_run",
    "task_compile",
    "context_sync",
    "context_sync",
  ] as const)(
    "injects selected skills for %s",
    async (selection) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-skill-injection-")));
      const workspaceRoot = join(root, "workspace");
      const userSkillsRoot = join(root, "user-skills");
      mkdirSync(workspaceRoot);
      execFileSync("git", ["init", "-q", "-b", "tutti/mainline"], { cwd: workspaceRoot });
      const userDir = join(userSkillsRoot, "fixture-reader");
      mkdirSync(userDir, { recursive: true });
      writeFileSync(
        join(userDir, "SKILL.md"),
        "---\nname: fixture-reader\ndescription: Test reader\n---\n\nUSER_SKILL_SENTINEL_83f42\n",
      );
      const selectedSkills = resolveCodexAppServerSkillInputs({
        selectionName: selection,
        userSkillsRoot,
      });
      const requests: string[] = [];
      let fixtureFailed = false;
      const server = createServer((request, reply) => {
        void (async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
          const bytes = Buffer.concat(chunks);
          const encoding = request.headers["content-encoding"];
          requests.push(
            (encoding === "gzip"
              ? gunzipSync(bytes)
              : encoding === "zstd"
                ? zstdDecompressSync(bytes)
                : bytes
            ).toString(),
          );
          const item = {
            id: "msg_fixture",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
          };
          reply.writeHead(200, { "content-type": "text/event-stream" });
          const events = [
            {
              type: "response.created",
              response: { id: "resp_fixture", status: "in_progress", output: [] },
            },
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { ...item, status: "in_progress", content: [] },
            },
            {
              type: "response.output_text.delta",
              item_id: item.id,
              output_index: 0,
              content_index: 0,
              delta: '{"ok":true}',
            },
            { type: "response.output_item.done", output_index: 0, item },
            {
              type: "response.completed",
              response: { id: "resp_fixture", status: "completed", output: [item] },
            },
          ];
          reply.end(
            events
              .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
              .join(""),
          );
        })().catch(() => {
          fixtureFailed = true;
          reply.destroy();
        });
      });
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Fixture listener failed");
        const options = {
          workspaceRoot,
          userSkillsRoot,
          skillSelectionName: selection,
          apiKey: "fixture-key",
          apiBaseUrl: `http://127.0.0.1:${address.port}/v1`,
          defaultModel: "gpt-5.6-terra",
          prompt: "No tool calls. Return the fixture result.",
          outputSchema: {
            type: "object",
            additionalProperties: false,
            required: ["ok"],
            properties: { ok: { type: "boolean" } },
          },
          validateOutput: (value: unknown): value is { ok: true } =>
            typeof value === "object" && value !== null && "ok" in value && value.ok === true,
          baseEnv: { PATH: process.env.PATH, HOME: root },
          requestTimeoutMs: 15_000,
          turnTimeoutMs: 15_000,
          webSearchMode: "disabled" as const,
        };
        const result =
          selection === "workspace_write_run"
            ? await runCodexAppServerWorkspaceWriteRun(options)
            : await runCodexAppServerReadOnlyProcedure(options);
        expect(result.output).toEqual({ ok: true });
        expect(requests).toHaveLength(1);
        expect(fixtureFailed).toBe(false);
        // Decode JSON escaping before checking exact body fragments.
        const payload: unknown = JSON.parse(requests[0] ?? "{}");
        if (!isRecord(payload) || !Array.isArray(payload.input))
          throw new Error("Missing fixture input");
        const input: unknown = payload.input;
        const text = (input as Array<{ content?: Array<{ text?: string }> }>)
          .flatMap((entry) => entry.content?.map((part) => part.text ?? "") ?? [])
          .join("\n");
        for (const skill of selectedSkills) {
          const body = readFileSync(skill.path, "utf8").split("---").slice(2).join("---").trim();
          expect(text).toContain(body);
        }
        expect(text).toContain("/references/external/file?source_ref=");
        expect(text.includes("USER_SKILL_SENTINEL_83f42")).toBe(
          selection === "workspace_write_run",
        );
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(root, { recursive: true, force: true });
      }
    },
    45_000,
  );
});
