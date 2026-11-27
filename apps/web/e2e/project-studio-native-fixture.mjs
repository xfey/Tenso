// Isolated Node fixture: keeping Host imports out of the browser's TypeScript program.
import { createLocalConsoleServer } from "../../server/src/server-shell/local-console/server.ts";
import { createPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import { join } from "node:path";

let app;
process.once("message", async ({ cwd, projects, desktop }) => {
  app = createLocalConsoleServer({
    cwd,
    tuttiHome: join(cwd, "home"),
    env: {},
    controlToken: "fixture-control",
    webStaticRoot: false,
    packageUpdateService: {
      getStatus: () =>
        Promise.resolve({ current_version: "0.1.123", status: "up_to_date", can_update: false }),
      beginUpdate: () => Promise.reject(new Error("fixture forbids updates")),
    },
  });
  app.addHook("onSend", (_request, reply, payload, done) => {
    done(
      null,
      _request.url === "/local-console/v1/projects" && reply.statusCode === 200
        ? JSON.stringify({ projects })
        : payload,
    );
  });
  app.addHook("onRequest", (request, _reply, done) => {
    process.send?.({ method: `${request.method} ${request.url}` });
    done();
  });
  // Optional UI-flow fixture: transport/session/account binding still run for real.
  // These routes substitute the OS picker and Host/model mutations, never user resources.
  let restoration;
  if (desktop)
    app.addHook("preHandler", (request, reply, done) => {
      if (
        request.url === "/local-console/v1/managed-projects/prepare" &&
        request.body.existing_project_id
      ) {
        const project = projects.find((p) => p.project_id === request.body.existing_project_id);
        if (!project) throw new Error("fixture target missing");
        restoration = {
          relay_origin: desktop.origin,
          draft: {
            ...request.body,
            project_id: project.project_id,
            state: "awaiting_authorization",
            expires_at: "2026-12-01T00:00:00.000Z",
          },
          preparation: {
            request_ref: request.body.request_ref,
            project_id: project.project_id,
            surface: project.surface_profile.kind,
            existing_relay_project_ref: project.relay_project_ref,
            installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
            installation_secret_hash: `sha256:${"a".repeat(64)}`,
            host_registration_secret_hash: `sha256:${"b".repeat(64)}`,
            handoff_token_hash: `sha256:${"c".repeat(64)}`,
            trial_consent: "trial-project-v1",
            expires_before: "2026-12-01T00:00:00.000Z",
          },
        };
        reply.send(restoration);
      } else if (restoration && request.url.startsWith("/local-console/v1/managed-projects/")) {
        const action = request.url.split("/").at(-1);
        if (action === "authorize") restoration.draft.state = "prepared";
        if (action === "validate") restoration.draft.state = "validated";
        if (action === "launch") {
          restoration.draft.state = "registered";
          process.send?.({ restored: true });
          reply.send({
            project: projects.find((p) => p.project_id === restoration.draft.project_id),
            project_created: false,
          });
        } else reply.send(restoration);
      }
      if (request.url === "/local-console/v1/folders/pick")
        reply.send({ kind: "selected", path: cwd });
      if (request.url === "/local-console/v1/account/managed-usage")
        reply.send({
          state: "ready",
          remaining: 120000,
          used: 0,
          request_count: 0,
          unit: "newapi_quota",
        });
      if (request.url === "/local-console/v1/folders/create")
        reply.send({ workspace_path: join(cwd, "周末慢报") });
      if (request.url === "/local-console/v1/projects/launch") {
        const project = {
          ...projects[0],
          display_name: request.body.project.display_name,
          workspace_path: request.body.workspace_path,
        };
        projects.push(project);
        reply.send({
          project,
          project_created: true,
          join_url: desktop.origin + "/join/desktop-fixture",
        });
      }
      if (request.url === `/local-console/v1/projects/${projects[0].project_id}/open`)
        reply.send({
          project: projects[0],
          handoff: { url: desktop.origin + "/join/desktop-fixture" },
          host_update: "not_required",
        });
      if (request.url.endsWith("/visibility")) {
        const project = projects.find((item) => request.url.includes(`/${item.project_id}/`));
        if (project) {
          project.hidden = request.body.hidden;
          reply.send({ status: "ok" });
        }
      }
      if (request.url.endsWith("/relocate")) {
        const project = projects.find((item) => request.url.includes(`/${item.project_id}/`));
        if (project) {
          project.workspace_path = request.body.workspace_path;
          reply.send({ status: "ok" });
        }
      }
      if (request.url.endsWith("/feishu-setup"))
        reply.send({
          state: "connected",
          group_url: "https://applink.feishu.cn/client/chat/open?chatId=oc_fixture",
        });
      done();
    });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  process.send?.({ origin });
});
process.once("SIGTERM", async () => {
  app?.server.closeAllConnections();
  await app?.close();
  process.exit(0);
});
