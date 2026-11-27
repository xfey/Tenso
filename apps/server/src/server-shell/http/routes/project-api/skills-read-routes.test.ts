import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  createProjectId,
  createRelayProjectRef,
  createRelayAccountRef,
  createRelayClientSessionId,
  createRelayPlatformSessionRef,
} from "@tutti/shared/ids";
import { getProjectUserSkillsRoot } from "../../../../skills/index.js";
import { MAX_SKILL_PREVIEW_BYTES } from "../../../../skills/constants.js";
import {
  createTrustedRelaySessionMetadataStore,
  TRUSTED_RELAY_METADATA_REQUEST_HEADER,
} from "../../../session/relay-session-context.js";
import { registerApiErrorHandler } from "../../validation.js";
import { WorkspaceEventBus } from "../../workspace-events.js";
import { registerSkillRoutes } from "./skills-routes.js";
import type { HostProjectApiRouteOptions } from "./types.js";

describe("Host Skills Surface read policy", () => {
  it.each(["standalone", "feishu"] as const)(
    "uses trusted %s authority to choose read policy",
    async (surface) => {
      const home = mkdtempSync(join(tmpdir(), "tutti-skill-route-"));
      const projectId = createProjectId();
      const relayProjectRef = createRelayProjectRef();
      const root = getProjectUserSkillsRoot(home, projectId);
      mkdirSync(join(root, "large"), { recursive: true });
      const content = `---\nname: large\ndescription: Guide\n---\n${"x".repeat(MAX_SKILL_PREVIEW_BYTES)}`;
      writeFileSync(join(root, "large", "SKILL.md"), content);
      const trustedMetadataStore = createTrustedRelaySessionMetadataStore();
      const time = "2026-09-10T12:00:00.000Z";
      const options: HostProjectApiRouteOptions = {
        surfaceProfile: { kind: surface, version: 1 },
        project: { project_id: projectId, display_name: "Test", identity_source: "git_config" },
        server: { version: "0.0.0", started_at: time, mode: "development" },
        relay: {
          getState: () => ({
            status: "connected",
            relay_url: "https://relay.example",
            relay_project_ref: relayProjectRef,
            join_token_reusable: false,
          }),
        },
        trustedMetadataStore,
        tuttiHome: home,
      };
      const app = Fastify({ logger: false });
      registerApiErrorHandler(app);
      registerSkillRoutes(app, { options, workspaceEvents: new WorkspaceEventBus() });
      function headers(label: "owner" | "member") {
        const common = {
          account_ref: createRelayAccountRef(),
          display_name: "Ada",
          avatar: { kind: "initials", initials: "AD", color: "green" },
          membership: { label, relay_project_ref: relayProjectRef, joined_at: time },
        };
        const metadata =
          surface === "standalone"
            ? {
                relay_session_context: {
                  ...common,
                  client_session_id: createRelayClientSessionId(),
                  client_session_created_at: time,
                },
              }
            : {
                feishu_platform_session_context: {
                  ...common,
                  platform_session_ref: createRelayPlatformSessionRef(),
                  platform_session_created_at: time,
                  platform_session_expires_at: "2026-09-11T12:00:00.000Z",
                  binding_ref: "binding_test",
                  installation_ref: "installation_test",
                  external_subject_ref: "open_id:test",
                },
              };
        return { [TRUSTED_RELAY_METADATA_REQUEST_HEADER]: trustedMetadataStore.stage(metadata) };
      }
      try {
        for (const label of ["owner", "member"] as const) {
          const list = await app.inject({ url: "/api/v1/skills", headers: headers(label) });
          expect(list.statusCode).toBe(200);
          expect(list.json<{ items: unknown[] }>().items).toHaveLength(1);
          const detail = await app.inject({
            url: "/api/v1/skills/large?mode=full&max_bytes=9999999",
            headers: headers(label),
          });
          expect(detail.statusCode).toBe(surface === "feishu" ? 413 : 200);
          if (surface === "feishu") {
            expect(detail.json()).toMatchObject({
              error: { code: "skill_read_limit_exceeded", retryable: false },
            });
            expect(detail.body).not.toContain(root);
            expect(detail.body).not.toContain(content);
          } else expect(detail.json<unknown>()).toMatchObject({ skill: { skill_md: content } });
        }
        const untrusted = await app.inject({
          url: "/api/v1/skills",
          headers: { "x-tutti-account-ref": "pretend-owner" },
        });
        expect(untrusted.statusCode).toBe(401);
      } finally {
        await app.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
