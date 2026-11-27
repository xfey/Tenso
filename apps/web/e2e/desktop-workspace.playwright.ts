import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createPrefixedId, createProjectId, ID_PREFIXES } from "@tutti/shared/ids";
import type { LocalConsoleProject } from "@tutti/api-client";

// Consumes the production Web build with VITE_TUTTI_RELAY_URL=''. Native WK authority has
// its own smoke; here only its two fixed messages and Relay projections are substituted.
test("Desktop uses real Console transport across login, creation and in-window entry", async ({
  page,
  browserName,
}) => {
  test.setTimeout(90_000);
  const origin = "https://desktop.tenso.test";
  const cwd = mkdtempSync(join(tmpdir(), "tenso-desktop-browser-"));
  const projectRef = createPrefixedId(ID_PREFIXES.relayProject);
  const desktopProjectId = createProjectId();
  const feishuRef = createPrefixedId(ID_PREFIXES.relayProject);
  const stoppedRef = createPrefixedId(ID_PREFIXES.relayProject);
  const feishuId = createProjectId();
  let creditRestored = false;
  const grantRef = createPrefixedId(ID_PREFIXES.projectModelGrant);
  const delegationRef = createPrefixedId(ID_PREFIXES.hostDelegation);
  const installationRef = createPrefixedId(ID_PREFIXES.hostInstallation);
  const account = {
    account_ref: createPrefixedId(ID_PREFIXES.relayAccount),
    email: "alex@example.test",
    display_name: "Alex Chen",
    profile_complete: true,
    avatar: { kind: "initials", initials: "AC", color: "green" },
  };
  const native = fork(
    fileURLToPath(new URL("./project-studio-native-fixture.mjs", import.meta.url)),
    [],
    {
      execArgv: ["--import", "tsx", "--conditions=development"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const methods: string[] = [];
  const started = new Promise<string>((resolve, reject) => {
    native.on("message", (message: { origin?: string; method?: string; restored?: boolean }) => {
      if (message.origin) resolve(message.origin);
      if (message.method) methods.push(message.method);
      if (message.restored) creditRestored = true;
    });
    native.once("error", reject);
    native.once("exit", () => reject(new Error("Console fixture exited")));
  });
  native.send({
    cwd,
    desktop: { origin },
    projects: [
      {
        project_id: desktopProjectId,
        display_name: "Weekend notes",
        workspace_path: join(cwd, "weekend"),
        surface_profile: { version: 1, kind: "standalone" },
        status: "online",
        provider_status: "configured",
        relay_project_ref: projectRef,
        relay_origin: origin,
        open_url: origin + "/projects?open=fixture",
      },
      {
        project_id: feishuId,
        display_name: "对答诗",
        workspace_path: join(cwd, "poem"),
        surface_profile: { version: 1, kind: "feishu" },
        status: "online",
        provider_status: "managed",
        relay_project_ref: feishuRef,
        relay_origin: origin,
      },
      {
        project_id: "prj_01M4J8VFDMBYSQ40E3JGWHE8GR",
        display_name: "Field notes",
        relay_project_ref: stoppedRef,
        relay_origin: origin,
        workspace_path: join(cwd, "field"),
        surface_profile: { version: 1, kind: "standalone" },
        status: "stopped",
        provider_status: "configured",
      },
    ],
  });
  const localOrigin = await started;
  const errors: string[] = [];
  const external: string[] = [];
  let openAtLogin = false;
  const nativeActions: string[] = [];
  let quitBusy = false;
  let entryRequests = 0,
    signedIn = false;
  let bridgeToken = "";
  let localRequests = 0;
  let accountHandoffs = 0;
  let entryUnavailable = false;
  let delayNextProjectRead = true;
  let startupProjectsPending = true;
  let selectedProjectReady = false;
  let workspaceOpenRequests = 0;
  let projectReads = 0;
  let releaseProjectRead: (() => void) | undefined;
  let projectReadReleased = false;
  const expireBridge = async () => {
    const response = await fetch(`${localOrigin}/local-console/bridge/v1/disconnect`, {
      method: "POST",
      headers: { origin, authorization: `Bearer ${bridgeToken}` },
    });
    expect(response.ok).toBe(true);
  };
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.exposeFunction(
      "desktopFixture",
      async (request: {
        action: string;
        enabled?: boolean;
        key?: string;
        url?: string;
        path?: string;
        token?: string;
        body?: string;
      }) => {
        if (["app_settings", "set_open_at_login"].includes(request.action)) {
          if (request.action === "set_open_at_login") {
            openAtLogin = request.enabled!;
            nativeActions.push(request.action);
          }
          return {
            version: "0.1.135",
            build: "113503",
            open_at_login: openAtLogin,
            login_approval_required: false,
            can_check_updates: true,
          };
        }
        if (
          ["check_updates", "reveal_folder", "drag_window", "quit_app"].includes(request.action)
        ) {
          nativeActions.push(request.action + (request.key ? ":" + request.key : ""));
          if (request.action === "quit_app" && quitBusy) {
            await page.evaluate(() =>
              window.dispatchEvent(
                new CustomEvent("tenso-exit-blocked", {
                  detail: { projects: ["prj_01M4J8VFDMBYSQ40E3JGWHE8GR"], busy: true },
                }),
              ),
            );
          }
          return { opened: true };
        }
        if (request.action === "open_external") {
          external.push(request.url!);
          return { opened: true };
        }
        if (request.action === "console_request") {
          localRequests++;
          if (request.token) bridgeToken = request.token;
          const response = await fetch(`${localOrigin}/local-console/bridge/v1${request.path}`, {
            method: "POST",
            headers: {
              origin,
              ...(request.body ? { "content-type": "application/json" } : {}),
              ...(request.token ? { authorization: `Bearer ${request.token}` } : {}),
            },
            ...(request.body ? { body: request.body } : {}),
          });
          let body = await response.text();
          if (
            request.path === "/request" &&
            request.body &&
            (JSON.parse(request.body) as { path?: string }).path === "/projects" &&
            response.ok
          ) {
            projectReads++;
            if (startupProjectsPending) {
              // Keep real transport and authentication while delaying Host readiness.
              const snapshot = JSON.parse(body) as {
                projects: LocalConsoleProject[];
                restoring?: boolean;
              };
              snapshot.restoring = true;
              snapshot.projects = snapshot.projects.map((project) =>
                project.project_id === desktopProjectId && selectedProjectReady
                  ? project
                  : {
                      ...project,
                      status: "stopped",
                      ...(project.project_id === desktopProjectId
                        ? { restore_state: "queued" as const }
                        : project.project_id === feishuId
                          ? { restore_state: "restoring" as const }
                          : {}),
                    },
              );
              body = JSON.stringify(snapshot);
            }
          }
          if (
            delayNextProjectRead &&
            request.path === "/request" &&
            request.body &&
            (JSON.parse(request.body) as { path?: string }).path === "/projects"
          ) {
            delayNextProjectRead = false;
            await new Promise<void>((resolve) => {
              releaseProjectRead = resolve;
            });
            projectReadReleased = true;
          }
          return { status: response.status, body };
        }
        entryRequests++;
        if (entryUnavailable) throw new Error("Fixture native entry unavailable");
        const response = await fetch(`${localOrigin}/local-console/v1/access-tokens`, {
          method: "POST",
          headers: { authorization: "Bearer fixture-control", "content-type": "application/json" },
          body: JSON.stringify({ source: "desktop", environment: { TUTTI_RELAY_URL: origin } }),
        });
        const result = (await response.json()) as { access_token: string };
        return { access_url: `${localOrigin}/console#access_token=${result.access_token}` };
      },
    );
    await page.addInitScript(() => {
      Object.defineProperty(window, "tensoDesktop", {
        value: {
          version: 1,
          capabilities: ["app_settings", "reveal_folder", "drag_window", "quit_app"],
          request: (request: unknown) =>
            (
              window as unknown as { desktopFixture: (value: unknown) => Promise<unknown> }
            ).desktopFixture(request),
        },
      });
    });
    await page.route(`${origin}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const send = (value: unknown, status = 200) =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
      if (path === "/api/v1/me")
        return signedIn
          ? send({ account })
          : send({ error: { code: "unauthorized", message: "Sign in" } }, 401);
      if (path === "/api/v1/auth/email/start")
        return send({
          disposition: { kind: "otp_sent" },
          result: {
            challenge: {
              challenge_ref: createPrefixedId(ID_PREFIXES.relayAuthChallenge),
              email_hint: "a***@example.test",
              expires_at: new Date(Date.now() + 600000).toISOString(),
            },
          },
        });
      if (path === "/api/v1/auth/email/verify") {
        signedIn = true;
        return send({ disposition: { kind: "authenticated" }, result: { account } });
      }
      if (path === "/api/v1/account/projects")
        return send({
          projects: [
            {
              relay_project_ref: feishuRef,
              display_name: "对答诗",
              surface: "feishu",
              role: "owner",
              host_status: "online",
            },
            {
              relay_project_ref: projectRef,
              display_name: "Weekend notes",
              surface: "standalone",
              role: "owner",
              host_status: "online",
            },
          ],
          truncated: false,
        });
      if (path === `/api/v1/projects/${projectRef}/open`) {
        workspaceOpenRequests++;
        return send({
          disposition: { kind: "opened" },
          result: { open_url: origin + "/projects" },
        });
      }
      if (path === "/api/v1/account/managed-usage")
        return send({
          state: "ready",
          remaining: 120000,
          used: 0,
          request_count: 0,
          unit: "newapi_quota",
        });
      if (path === "/api/v1/account/managed-access")
        return send({
          delegations: [
            {
              delegation_ref: delegationRef,
              grant_ref: grantRef,
              installation_ref: installationRef,
              relay_project_ref: feishuRef,
              project_name: "对答诗",
              surface: "feishu",
              created_at: "2026-10-14T00:00:00.000Z",
              state: creditRestored ? "active" : "revoked",
              downstream_keys: creditRestored ? "not_requested" : "confirmed",
            },
          ],
          sessions: [],
          truncated: false,
        });
      if (path === "/api/v1/local-console/account-handoffs") {
        accountHandoffs++;
        return send({ status: "registered" });
      }
      if (path === "/api/v1/join/desktop-fixture")
        return send({
          account,
          next: { kind: "accept_join" },
          relay_project: {
            relay_project_ref: projectRef,
            display_name: "周末慢报",
            host_status: "online",
          },
        });
      if (path.startsWith("/api/")) return send({}, 404);
      const asset = /^\/assets\/[A-Za-z0-9_.-]+$/u.test(path) ? path.slice(1) : "index.html";
      return route.fulfill({
        path: process.env.TENSO_DESKTOP_SMOKE_WEB_ROOT
          ? join(process.env.TENSO_DESKTOP_SMOKE_WEB_ROOT, asset)
          : fileURLToPath(new URL(`../dist/${asset}`, import.meta.url)),
      });
    });
    if (browserName === "chromium")
      await page.context().grantPermissions(["local-network-access"], { origin });
    await page.setViewportSize({ width: 1240, height: 820 });
    await page.clock.install();
    await page.goto(origin + "/projects");
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    expect(entryRequests).toBe(0);
    await expect(page.getByRole("complementary", { name: "App navigation" })).toHaveCount(0);
    await expect(page.locator(".homepage-motion-frame")).toBeVisible();
    await page.waitForTimeout(4000);
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-login.png"),
    });
    await page.getByRole("textbox", { name: "Email", exact: true }).fill("alex@example.test");
    await page.getByRole("button", { name: "Send code", exact: true }).click();
    await page.getByRole("textbox", { name: "Email verification code" }).fill("123456");
    await page.getByRole("button", { name: "Verify email code", exact: true }).click();
    await expect(page.getByRole("region", { name: "Get started" })).toBeVisible();
    await expect(page.locator(".desktop-project-row")).toHaveCount(0);
    await expect(page.locator(".desktop-sidebar-status")).toHaveText("Loading projects…");
    await expect.poll(() => !!releaseProjectRead).toBe(true);
    releaseProjectRead!();
    await expect(page.locator(".desktop-sidebar-status")).toHaveText("Resuming projects…");
    const restoringProject = page
      .locator(".desktop-sidebar")
      .getByRole("button", { name: /Weekend notes/ });
    await expect(restoringProject).toBeVisible();
    await expect(restoringProject.getByRole("img", { name: "Connecting…" })).toBeVisible();
    await restoringProject.click();
    await expect(page.getByText("Connecting…", { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        methods.some((method) => method.endsWith(`/${desktopProjectId}/restore-priority`)),
      )
      .toBe(true);
    expect(workspaceOpenRequests).toBe(0);
    selectedProjectReady = true;
    await page.clock.runFor(2_100);
    await expect.poll(() => workspaceOpenRequests).toBe(1);
    await expect(page.getByRole("region", { name: "Get started" })).toBeVisible();
    // The selected workspace opens while the other project's restore is still pending.
    await expect(page.locator(".desktop-sidebar-status")).toHaveText("Resuming projects…");
    startupProjectsPending = false;
    const beforeRestore = projectReads;
    await page.clock.runFor(2_100);
    await expect(page.locator(".desktop-sidebar-status")).toHaveCount(0);
    expect(projectReads).toBeGreaterThan(beforeRestore);
    await expect(
      page.locator(".desktop-sidebar").getByRole("button", { name: "Weekend notes", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".desktop-sidebar").getByRole("button", { name: "Field notes", exact: true }),
    ).toBeHidden();
    const afterRestore = projectReads;
    await page.clock.runFor(10_000);
    expect(projectReads).toBe(afterRestore);
    expect(entryRequests).toBe(1);
    const dismissNotification = page.getByRole("button", { name: "Dismiss notification" });
    if (await dismissNotification.count()) await dismissNotification.click();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-start.png"),
    });
    await expect(page.locator(".desktop-sidebar-footer > button")).toHaveCount(1);
    await expect(page.locator(".desktop-status-dot")).toHaveCount(0);
    const top = await page.getByRole("button", { name: "New project", exact: true }).boundingBox();
    const toolbar = await page.locator(".desktop-toolbar").boundingBox();
    expect(Math.abs(top!.y - toolbar!.height)).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Join project", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();

    await page.locator(".desktop-toolbar").click({ position: { x: 400, y: 20 } });
    await page.locator(".desktop-sidebar").click({ position: { x: 100, y: 500 } });
    await expect
      .poll(() => nativeActions.filter((action) => action === "drag_window").length)
      .toBe(2);
    await page.getByRole("button", { name: "Alex Chen", exact: true }).click();
    await expect(page.locator(".desktop-settings-content[aria-label=Settings]")).toBeVisible();
    const language = page
      .locator("select")
      .filter({ has: page.locator('option[value="zh-Hans"]') });
    await language.selectOption("zh-Hans");
    await expect(language).toHaveValue("zh-Hans");
    await expect(page.getByRole("button", { name: "退出 Tenso", exact: true })).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("desktop-settings-zh.png"),
      animations: "disabled",
    });
    expect(await page.evaluate(() => localStorage.getItem("tenso.user-language"))).toBe("zh-Hans");
    await language.selectOption("en");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Open at Login" })).not.toBeChecked();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-app-settings.png"),
    });
    await page.getByRole("switch", { name: "Open at Login" }).click();
    await expect(page.getByRole("switch", { name: "Open at Login" })).toBeChecked();
    await expect.poll(() => openAtLogin).toBe(true);
    if (browserName === "chromium")
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await page.getByRole("button", { name: "Copy diagnostics", exact: true }).click();
    await expect(page.getByText("Diagnostics copied", { exact: true })).toBeVisible();
    // WebKit supports a user-gesture write, but has no automated clipboard-read permission.
    if (browserName === "chromium") {
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect((JSON.parse(copied) as { product: string }).product).toBe("Tenso");
      expect(copied).not.toContain(account.email);
    }
    await page.locator(".desktop-sidebar-stopped summary").click();
    await page.getByRole("button", { name: "Field notes", exact: true }).click();
    await page.getByRole("button", { name: "Locate folder", exact: true }).click();
    await expect.poll(() => methods.some((method) => method.endsWith("/relocate"))).toBe(true);
    await page.getByRole("button", { name: "Remove from this Mac", exact: true }).click();
    await expect(page.getByText("Files and history will be kept.")).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("project-maintenance.png"),
    });
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(
      page.locator(".desktop-sidebar").getByRole("button", { name: "Field notes", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Alex Chen", exact: true }).click();
    await page.getByText("Removed projects", { exact: true }).click();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("project-restore.png"),
    });
    // A late background response must not hide a project restored in the meantime.
    delayNextProjectRead = true;
    releaseProjectRead = undefined;
    projectReadReleased = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => releaseProjectRead !== undefined).toBe(true);
    await page.getByRole("button", { name: /Field notes.*Restore/ }).click();
    await expect(page.getByText("Removed projects", { exact: true })).toHaveCount(0);
    releaseProjectRead!();
    await expect.poll(() => projectReadReleased).toBe(true);
    await page.locator(".desktop-sidebar-stopped summary").click();
    await expect(
      page.locator(".desktop-sidebar").getByRole("button", { name: "Field notes", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Check for updates" }).click();
    await page.getByRole("button", { name: "Show projects folder in Finder" }).click();
    await page.getByRole("button", { name: "Quit Tenso", exact: true }).click();
    expect(nativeActions).toEqual([
      "drag_window",
      "drag_window",
      "set_open_at_login",
      "check_updates",
      "reveal_folder:projects",
      "quit_app",
    ]);
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Help", exact: true }).click();
    expect(external.pop()).toBe("https://how.tenso.work");
    await page
      .locator(".desktop-sidebar")
      .getByRole("button", { name: "Join project", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-join-entry.png"),
    });
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Alex Chen", exact: true }).click();
    await page.getByRole("button", { name: /Tenso credit/ }).click();
    await expect(page.getByRole("dialog")).toContainText("120,000");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 600 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.setViewportSize({ width: 1240, height: 820 });
    await page
      .locator(".desktop-sidebar")
      .getByRole("button", { name: /^对答诗/u })
      .click();
    const feishuRow = page
      .locator(".desktop-sidebar")
      .getByRole("button", { name: "对答诗", exact: true });
    await expect(feishuRow).toHaveAttribute("aria-expanded", "true");
    const children = page.locator(".desktop-project-children");
    await expect(children.getByRole("button")).toHaveCount(1);
    await expect(children.getByRole("button", { name: "Settings", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await feishuRow.click();
    await expect(children).toBeHidden();
    await feishuRow.click();
    await expect(children).toBeVisible();
    await expect(page.getByRole("button", { name: "Open in Feishu" })).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-feishu.png"),
    });
    const localManagement = page.getByRole("region", {
      name: "Local project management",
      exact: true,
    });
    await expect(localManagement).toHaveClass(/is-subtle/);
    await expect(page.locator(".desktop-settings-content > section").last()).toHaveAttribute(
      "aria-label",
      "Local project management",
    );
    await expect(localManagement.getByText("Model access", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Source Tenso credit.*Disabled.*Change/ }),
    ).toBeVisible();
    const authorization = page
      .locator(".desktop-setting-row")
      .filter({ hasText: "Your authorization" });
    await expect(
      authorization.getByRole("button", { name: "Restore authorization" }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("credit-disabled.png"),
      animations: "disabled",
    });
    await authorization.getByRole("button", { name: "Restore authorization" }).click();
    await expect(authorization.getByRole("button", { name: "Disable Tenso credit" })).toBeVisible();
    expect(methods.filter((value) => value.endsWith("/managed-projects/authorize"))).toHaveLength(
      1,
    );
    expect(methods.filter((value) => value.endsWith("/managed-projects/launch"))).toHaveLength(1);
    await expect(page.getByRole("button", { name: "Restore authorization" })).toHaveCount(0);
    await page.getByRole("button", { name: /Source Tenso credit Change/ }).click();
    const modelDialog = page.getByRole("dialog", { name: "Model access" });
    await expect(modelDialog.getByRole("radio", { name: /Custom endpoint/ })).toBeChecked();
    await expect(modelDialog.getByRole("textbox", { name: "Base URL" })).toBeVisible();
    await modelDialog.getByLabel("API key", { exact: true }).fill("fixture-secret-only");
    await modelDialog.getByRole("radio", { name: /Tenso credit/ }).check();
    await expect(modelDialog.getByRole("button", { name: "Save and restart" })).toBeDisabled();
    await modelDialog.getByRole("radio", { name: /Custom endpoint/ }).check();
    await expect(modelDialog.getByLabel("API key", { exact: true })).toHaveValue("");
    await page.screenshot({
      path: test.info().outputPath("desktop-model-access.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 800, height: 600 });
    await expect(modelDialog.getByRole("button", { name: "Save and restart" })).toBeInViewport();
    await expect(modelDialog.getByRole("textbox", { name: "Base URL" })).toHaveCSS(
      "min-height",
      "42px",
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      800,
    );
    await page.screenshot({
      path: test.info().outputPath("desktop-model-access-narrow.png"),
      animations: "disabled",
    });
    await modelDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.setViewportSize({ width: 1240, height: 820 });
    await page.getByRole("button", { name: "Open in Feishu" }).click();
    expect(external.pop()).toBe("https://applink.feishu.cn/client/chat/open?openChatId=oc_fixture");
    await page.getByRole("button", { name: "Show project folder in Finder" }).click();
    expect(nativeActions.at(-1)).toBe(`reveal_folder:${feishuId}`);
    await page.locator(".desktop-sidebar").getByRole("button", { name: "New project" }).click();
    await expect(page.getByRole("group", { name: "Where will you work?" })).toBeVisible();
    await page.getByRole("radio", { name: "Feishu", exact: true }).check();
    await expect(
      page.getByRole("radio", { name: "Tenso Workspace", exact: true }),
    ).not.toBeChecked();
    await page.getByRole("radio", { name: "Tenso Workspace", exact: true }).check();
    await page.getByRole("textbox", { name: "Project name" }).fill("周末慢报");
    // Real bridge revocation models expired local authority. Only the clock/visibility and native
    // rendezvous are substituted: no cloud heartbeat, no form remount and one recovery per episode.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const beforeIdle = { localRequests, entryRequests, accountHandoffs };
    await expireBridge();
    await page.clock.fastForward(16 * 60_000);
    expect(localRequests).toBe(beforeIdle.localRequests);
    expect(accountHandoffs).toBe(beforeIdle.accountHandoffs);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    await expect.poll(() => accountHandoffs).toBe(beforeIdle.accountHandoffs + 1);
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("周末慢报");
    await expect(page.getByRole("button", { name: "Reconnect this Mac" })).toHaveCount(0);
    expect(entryRequests).toBe(beforeIdle.entryRequests + 1);

    // Automatic failure is bounded; the existing manual action recovers in place as well.
    await expireBridge();
    entryUnavailable = true;
    await page.clock.fastForward(6 * 60_000);
    await expect(
      page.getByRole("button", { name: "Reconnect this Mac", includeHidden: true }),
    ).toBeVisible();
    const afterFailure = entryRequests;
    await page.clock.fastForward(16 * 60_000);
    expect(entryRequests).toBe(afterFailure);
    entryUnavailable = false;
    // Dialog stays open, so invoke the existing footer action without dismissing the draft.
    await page
      .getByRole("button", { name: "Reconnect this Mac", includeHidden: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.getByRole("button", { name: "Reconnect this Mac" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("周末慢报");
    expect(entryRequests).toBe(afterFailure + 1);
    await page.evaluate(() => {
      localStorage.setItem("tenso.user-language", "zh-Hans");
      window.dispatchEvent(new Event("storage"));
    });
    await expect(page.getByRole("textbox", { name: "项目名称", exact: true })).toHaveValue(
      "周末慢报",
    );
    await expect(page.getByRole("heading", { name: "模型接入", exact: true })).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("desktop-create-zh.png"),
      animations: "disabled",
    });
    expect(
      methods.filter((value) => value === "POST /local-console/v1/projects/launch"),
    ).toHaveLength(0);
    await page.evaluate(() => {
      localStorage.setItem("tenso.user-language", "en");
      window.dispatchEvent(new Event("storage"));
    });
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("tenso-exit-blocked", {
          detail: { projects: [], busy: true },
        }),
      ),
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".desktop-sidebar")).toBeHidden();
    await page.getByRole("button", { name: "Back to Tenso", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("周末慢报");
    await expect(page.getByRole("button", { name: /Change project location:/ })).toContainText(
      "~/Tenso/周末慢报",
    );
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-create.png"),
    });
    await page.getByRole("button", { name: /Change project location:/ }).click();
    await expect(page.getByRole("button", { name: /Change project location:/ })).toContainText(
      cwd + "/周末慢报",
    );
    await expect(page.getByRole("heading", { name: "Model access", exact: true })).toBeVisible();
    await page.getByRole("radio", { name: /Custom endpoint/ }).check();
    await expect(page.getByRole("button", { name: "Launch and continue" })).toBeDisabled();
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("周末慢报");
    await page.getByRole("textbox", { name: "Base URL" }).fill("https://model.example.test/v1");
    await page.getByLabel("API key", { exact: true }).fill("fixture-only");
    await page.getByRole("combobox", { name: "Model", exact: true }).fill("fixture-model");
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-model.png"),
    });
    await page.setViewportSize({ width: 800, height: 600 });
    await expect(page.getByRole("button", { name: "Launch and continue" })).toBeInViewport();
    await page.getByRole("button", { name: "Launch and continue" }).click();
    await expect(page).toHaveURL(origin + "/join/desktop-fixture");
    await expect(page.locator(".desktop-shell")).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);
    expect(entryRequests).toBe(afterFailure + 1);
    expect(
      methods.filter((value) => value === "POST /local-console/v1/projects/launch"),
    ).toHaveLength(1);
    if ((await page.locator(".desktop-sidebar-stopped").getAttribute("open")) === null)
      await page.locator(".desktop-sidebar-stopped summary").click();
    await page.getByRole("button", { name: "Field notes", exact: true }).click();
    await expect(page.getByRole("button", { name: "Start project", exact: true })).toBeEnabled();
    quitBusy = true;
    await page.getByRole("button", { name: "Alex Chen", exact: true }).click();
    await page.getByRole("button", { name: "Quit Tenso", exact: true }).click();
    await expect(page.getByRole("region", { name: "Quit Tenso" })).toContainText(
      "1 project is still working",
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.setViewportSize({ width: 1240, height: 820 });
    await expect(page.locator(".desktop-sidebar")).toBeHidden();
    await expect(page.getByRole("button", { name: "Back to Tenso", exact: true })).toBeVisible();
    await page.evaluate(() => {
      localStorage.setItem("tenso.user-language", "zh-Hans");
      window.dispatchEvent(new Event("storage"));
    });
    await expect(page.getByRole("button", { name: "返回 Tenso", exact: true })).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("desktop-quit-zh.png"),
      animations: "disabled",
    });
    await page.evaluate(() => {
      localStorage.setItem("tenso.user-language", "en");
      window.dispatchEvent(new Event("storage"));
    });
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath("desktop-quit-waiting.png"),
    });
    await page.getByRole("button", { name: "Back to Tenso", exact: true }).click();
    await expect(page.locator(".desktop-sidebar")).toBeVisible();
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("tenso-exit-blocked", {
          detail: { projects: ["prj_01M4J8VFDMBYSQ40E3JGWHE8GR"], busy: true },
        }),
      ),
    );
    await page
      .getByRole("region", { name: "Quit Tenso" })
      .getByRole("button", { name: "Field notes", exact: true })
      .click();
    await expect(page.getByRole("button", { name: "Start project", exact: true })).toBeEnabled();

    await expect(
      page
        .locator(".desktop-project-children")
        .getByRole("button", { name: "Settings", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Alex Chen", exact: true }).click();
    await page.getByRole("button", { name: "Open in browser", exact: true }).click();
    expect(external).toEqual([origin + "/projects"]);
    for (const width of [1024, 800]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    // A deep link never starts a stopped project; native management stays available.
    const launchesBeforeLink = methods.filter((value) => value.endsWith("/launch")).length;
    await page.evaluate((path) => {
      history.pushState({}, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, "/projects?open=" + stoppedRef);
    await expect(page).toHaveURL(/local=prj_01M4J8VFDMBYSQ40E3JGWHE8GR/);
    await expect(page.getByRole("button", { name: "Start project", exact: true })).toBeEnabled();
    expect(methods.filter((value) => value.endsWith("/launch"))).toHaveLength(launchesBeforeLink);
    await page.evaluate(() => {
      history.pushState({}, "", "/projects?create=1");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.getByRole("dialog", { name: "New project", exact: true })).toBeVisible();
    expect(methods.filter((value) => value.endsWith("/launch"))).toHaveLength(launchesBeforeLink);
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    expect(errors).toEqual([]);
  } finally {
    releaseProjectRead?.();
    native.kill("SIGTERM");
    await once(native, "exit");
    rmSync(cwd, { recursive: true, force: true });
  }
});
