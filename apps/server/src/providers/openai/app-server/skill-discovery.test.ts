import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverCodexAppServerSkills } from "./skill-discovery.js";

describe("selected skill discovery", () => {
  it("registers only selected skill roots and checks enabled exact file identities", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-discovery-")));
    try {
      const skill = { name: "read-references", path: join(root, "read-references", "SKILL.md") };
      const calls: unknown[] = [];
      const client = {
        request: (method: string, params: unknown) => {
          calls.push({ method, params });
          return Promise.resolve({ data: [{ cwd: root, skills: [{ ...skill, enabled: true }] }] });
        },
      };
      await discoverCodexAppServerSkills({
        client,
        cwd: root,
        skills: [skill],
        requestTimeoutMs: 100,
      });
      expect(calls).toEqual([
        {
          method: "skills/extraRoots/set",
          params: { extraRoots: [join(root, "read-references")] },
        },
        { method: "skills/list", params: { cwds: [root], forceReload: true } },
      ]);
      calls.length = 0;
      await discoverCodexAppServerSkills({ client, cwd: root, skills: [], requestTimeoutMs: 100 });
      expect(calls).toEqual([]);
      for (const result of [
        undefined,
        { data: [] },
        {
          data: [
            {
              cwd: root,
              skills: [
                { ...skill, enabled: false },
                { ...skill, enabled: true, path: join(root, "wrong", "SKILL.md") },
              ],
            },
          ],
        },
      ]) {
        await expect(
          discoverCodexAppServerSkills({
            client: { request: () => Promise.resolve(result) },
            cwd: root,
            skills: [skill],
            requestTimeoutMs: 100,
          }),
        ).rejects.toMatchObject({ code: "skill_discovery_failed" });
      }
      await expect(
        discoverCodexAppServerSkills({
          client: {
            request: () => Promise.reject(new Error("secret-and-private-path")),
          },
          cwd: root,
          skills: [skill],
          requestTimeoutMs: 100,
        }),
      ).rejects.toMatchObject({
        message: "Codex app-server could not discover the selected skills.",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
