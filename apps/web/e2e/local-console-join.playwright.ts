import { expect, test, type Page } from "@playwright/test";

const joinUrl = "https://relay.example.test/join/local-console-new-project";

async function installLocalConsoleApi(
  page: Page,
  launch:
    | {
        kind: "success";
        projectCreated: boolean;
        surface?: "standalone" | "feishu";
        initiallyStopped?: boolean;
      }
    | { kind: "failure" },
): Promise<{ feishuSetupReads: () => number }> {
  const configuredSurface = launch.kind === "success" ? (launch.surface ?? "standalone") : null;
  let launchedProject: Record<string, unknown> | null =
    launch.kind === "success" && launch.initiallyStopped === true
      ? {
          project_id: "prj_local_console_test",
          relay_project_ref: "relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          surface_profile: { kind: configuredSurface, version: 1 },
          display_name: "site",
          workspace_path: "/workspace/site",
          status: "stopped",
          provider_status: "configured",
        }
      : null;
  let feishuSetupReadCount = 0;
  let groupConnected = false;
  const feishuSetup = {
    state: "pairing_required",
    pairing_code: "ABCDEFGHJKLMNPQRSTUV",
    command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
    expires_at: "2026-08-26T00:10:00.000Z",
    visibility: "visible_once",
  } as const;

  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.href === joinUrl) {
      await route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Relay join</title><h1>Relay join flow</h1>",
      });
      return;
    }

    if (url.hostname === "applink.feishu.cn" && url.searchParams.has("fixture")) {
      groupConnected = true;
      await route.fulfill({ contentType: "text/html", body: "<h1>Feishu confirmed</h1>" });
      return;
    }
    if (url.pathname.endsWith("/feishu-group-setup")) {
      const setup = {
        status: groupConnected ? "connected" : "authorization_required",
        project_name: "site",
        ...(groupConnected
          ? { group_url: "https://applink.feishu.cn/client/chat/open?chatId=oc_fixture" }
          : {}),
      };
      await route.fulfill({
        json:
          request.method() === "POST"
            ? { setup, launch_url: "https://applink.feishu.cn/client/web_app/open?fixture=tenso" }
            : setup,
      });
      return;
    }

    if (!url.pathname.startsWith("/local-console/v1/")) {
      await route.continue();
      return;
    }

    if (url.pathname === "/local-console/v1/bootstrap") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          csrf_token: "local-console-csrf",
          default_projects_directory: "/workspace/Tenso",
          version: "0.1.75",
          invocation: {
            source: "terminal",
            current_directory: "/workspace/site",
          },
          platform: "darwin",
          folder_picker: "macos",
        }),
      });
      return;
    }

    if (url.pathname === "/local-console/v1/projects" && request.method() === "GET") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ projects: launchedProject === null ? [] : [launchedProject] }),
      });
      return;
    }

    if (url.pathname === "/local-console/v1/folders/create") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ workspace_path: "/workspace/Tenso/site" }),
      });
      return;
    }
    if (url.pathname === "/local-console/v1/providers/models") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ kind: "ok", models: ["model-a"] }),
      });
      return;
    }

    if (
      url.pathname === "/local-console/v1/projects/prj_local_console_test/feishu-setup" &&
      request.method() === "GET"
    ) {
      feishuSetupReadCount += 1;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(feishuSetup),
      });
      return;
    }

    if (url.pathname === "/local-console/v1/projects/launch") {
      if (launch.kind === "failure") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "provider_validation_failed",
              message: "Provider validation failed",
              retryable: false,
            },
          }),
        });
        return;
      }

      const surface = configuredSurface ?? "standalone";
      launchedProject = {
        project_id: "prj_local_console_test",
        relay_project_ref: "relay_project_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        surface_profile: { kind: surface, version: 1 },
        display_name: "site",
        workspace_path: "/workspace/site",
        status: "online",
        provider_status: "configured",
      };
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          project: launchedProject,
          project_created: launch.projectCreated,
          ...(surface === "standalone" ? { join_url: joinUrl } : {}),
          ...(surface === "feishu"
            ? {
                feishu_setup: feishuSetup,
              }
            : {}),
        }),
      });
      return;
    }

    await route.fulfill({ status: 404, body: "Unhandled Local Console mock route" });
  });

  return { feishuSetupReads: () => feishuSetupReadCount };
}

async function installInterruptedLaunchRecoveryApi(page: Page): Promise<void> {
  const project = {
    project_id: "prj_interrupted_launch",
    surface_profile: { kind: "standalone", version: 1 },
    display_name: "Interrupted project",
    workspace_path: "/Users/example/.tutti-dev/workspaces/interrupted",
    status: "online",
    provider_status: "configured",
    provider_model: "gpt-5.5",
    relay_project_ref: "relay_project_interrupted",
    open_url: "https://relay.example.test/projects?open=interrupted",
  } as const;

  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.href === joinUrl) {
      await route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Relay join</title><h1>Relay join flow</h1>",
      });
      return;
    }
    if (!url.pathname.startsWith("/local-console/v1/")) {
      await route.continue();
      return;
    }
    if (url.pathname === "/local-console/v1/bootstrap") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          csrf_token: "local-console-csrf",
          default_projects_directory: "/workspace/Tenso",
          version: "0.1.75",
          invocation: { source: "desktop" },
          platform: "darwin",
          folder_picker: "macos",
        }),
      });
      return;
    }
    if (url.pathname === "/local-console/v1/projects" && request.method() === "GET") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ projects: [project] }),
      });
      return;
    }
    if (
      url.pathname === "/local-console/v1/projects/prj_interrupted_launch/open" &&
      request.method() === "POST"
    ) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          project,
          handoff: { kind: "project_join", url: joinUrl },
          host_update: "not_needed",
        }),
      });
      return;
    }

    await route.fulfill({ status: 404, body: "Unhandled Local Console mock route" });
  });
}

async function completeNewProjectDialog(
  page: Page,
  surface: "standalone" | "feishu" = "standalone",
): Promise<void> {
  await page.goto("/console");
  await expect(page).toHaveTitle("Projects | Tenso");
  await expect(page.getByLabel("Tenso version 0.1.75")).toBeVisible();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name", { exact: true }).fill("site");
  await page.getByRole("button", { name: "Continue" }).click();
  if (surface === "feishu") await page.getByRole("radio", { name: /Feishu/u }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /Custom endpoint/u }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Base URL").fill("https://provider.example.test/v1");
  await page.getByLabel("API key").fill("local-provider-secret");
  await page.getByRole("button", { name: "Check models" }).click();
  const model = page.getByRole("combobox", { name: "Model", exact: true });
  await model.fill("model-a");
  await model.press("Enter");
  await expect(page.getByRole("button", { name: "Launch and continue" })).toBeEnabled();
}

test("continues a successful Standalone launch into the returned Relay join flow", async ({
  page,
}) => {
  await installLocalConsoleApi(page, { kind: "success", projectCreated: false });
  await completeNewProjectDialog(page);

  await page.getByRole("button", { name: "Launch and continue" }).click();

  await expect(page).toHaveURL(joinUrl);
  await expect(page.getByRole("heading", { name: "Relay join flow" })).toBeVisible();
});

test("keeps a successful Feishu launch in Local Console with only runtime controls", async ({
  page,
}) => {
  const api = await installLocalConsoleApi(page, {
    kind: "success",
    projectCreated: true,
    surface: "feishu",
  });
  await completeNewProjectDialog(page, "feishu");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: new URL(page.url()).origin,
  });

  await page.getByRole("button", { name: "Launch and continue" }).click();

  await expect(page).toHaveURL(/\/console$/u);
  await expect(page.getByRole("heading", { name: "Connect Feishu" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Feishu", exact: true })).toBeEnabled();
  await expect(page.getByLabel("Connection command", { exact: true })).toHaveCount(0);
  await page.screenshot({ animations: "disabled", path: "/tmp/tenso-feishu-app-review.png" });
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Connect Feishu", exact: true }).click();
  const popup = await popupPromise;
  await expect(popup.getByRole("heading", { name: "Feishu confirmed" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open in Feishu" })).toBeVisible();
  // Older Relay/Host responses must also navigate with the official parameter.
  await expect(page.getByRole("link", { name: "Open in Feishu" })).toHaveAttribute(
    "href",
    "https://applink.feishu.cn/client/chat/open?openChatId=oc_fixture",
  );
  await popup.close();

  const projectRow = page.locator(".local-console-project-row");
  await expect(projectRow.locator(".local-console-project-surface")).toHaveText("Feishu");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(projectRow.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect(projectRow.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(projectRow.getByRole("button", { name: "Open", exact: true })).toHaveCount(0);
  await expect(projectRow.getByRole("button", { name: "Invite", exact: true })).toHaveCount(0);

  await projectRow.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connect Feishu" })).toBeVisible();
  expect(api.feishuSetupReads()).toBe(1);
});

test("guides a Feishu home-screen detour until the account is confirmed", async ({ page }) => {
  await installLocalConsoleApi(page, {
    kind: "success",
    projectCreated: true,
    surface: "feishu",
  });
  let authorized = false;
  await page.route("**/feishu-group-setup", async (route) => {
    const setup = {
      status: authorized ? "ready" : "authorization_required",
      project_name: "site",
    };
    await route.fulfill({
      json:
        route.request().method() === "POST"
          ? { setup, launch_url: "https://applink.feishu.cn/client/web_app/open?fixture=tenso" }
          : setup,
    });
  });
  await completeNewProjectDialog(page, "feishu");
  await page.getByRole("button", { name: "Launch and continue" }).click();
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Connect Feishu", exact: true }).click();
  const popup = await popupPromise;
  await expect(page.getByText("Complete the confirmation in Feishu.")).toBeVisible();
  await expect(page.getByText(/Only seeing the Feishu home screen/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue in Feishu" })).toBeEnabled();
  authorized = true;
  await expect(page.getByText("Complete the confirmation in Feishu.")).toBeVisible();
  await expect(page.getByText(/Only seeing the Feishu home screen/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open in Feishu" })).toHaveCount(0);
  await popup.close();
});

test("opens the same Feishu connection dialog after Resume", async ({ page }) => {
  await installLocalConsoleApi(page, {
    kind: "success",
    projectCreated: false,
    surface: "feishu",
    initiallyStopped: true,
  });
  await page.goto("/console");

  const projectRow = page.locator(".local-console-project-row");
  await expect(
    projectRow.getByRole("button", { name: "Start project", exact: true }),
  ).toBeVisible();
  await projectRow.getByRole("button", { name: "Start project", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Connect Feishu" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Feishu", exact: true })).toBeEnabled();
  await expect(page.getByText("site is ready")).toHaveCount(0);
});

test("keeps the New project dialog in place when Launch fails", async ({ page }) => {
  await installLocalConsoleApi(page, { kind: "failure" });
  await completeNewProjectDialog(page);

  await page.getByRole("button", { name: "Launch and continue" }).click();

  await expect(page).toHaveURL(/\/console$/u);
  await expect(page.getByRole("heading", { name: "New project" })).toBeVisible();
  await expect(page.getByText("Launch failed")).toBeVisible();
});

test("the existing Open action resumes Join after a completed launch handoff was interrupted", async ({
  page,
}) => {
  await installInterruptedLaunchRecoveryApi(page);
  await page.goto("/console");

  const projectRow = page.locator(".local-console-project-row");
  await expect(projectRow.getByText("Online", { exact: true })).toHaveCount(0);
  await expect(projectRow.locator(".local-console-provider-model")).toHaveText("gpt-5.5");
  await expect(projectRow.locator(".local-console-project-path-prefix")).toHaveText(
    "/Users/example/.tutti-dev/workspaces",
  );
  await expect(projectRow.locator(".local-console-project-path-name")).toHaveText("interrupted");
  await expect(
    projectRow.getByRole("button", { name: "Open", exact: true }).locator("svg"),
  ).toHaveClass(/lucide-arrow-right/u);

  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  const popup = await popupPromise;

  await expect(popup).toHaveURL(joinUrl);
  await expect(popup.getByRole("heading", { name: "Relay join flow" })).toBeVisible();
});

for (const lostResponse of [false, true]) {
  test(`custom model access validates busy recovery and lost response=${lostResponse}`, async ({
    page,
  }) => {
    let mode = "managed";
    let attempts = 0;
    const secretsSent: string[] = [];
    await page.route("**/local-console/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      let body: unknown;
      if (path.endsWith("/bootstrap"))
        body = {
          csrf_token: "fixture-csrf",
          capabilities: ["managed_to_byok_v1"],
          version: "test",
          invocation: { source: "desktop" },
          platform: "darwin",
          folder_picker: "macos",
        };
      else if (path.endsWith("/projects"))
        body = {
          projects: [
            {
              project_id: "prj_custom_model",
              display_name: "Existing project",
              workspace_path: "/workspace/existing",
              surface_profile: { kind: "standalone", version: 1 },
              provider_status: mode,
              status: "online",
            },
          ],
        };
      else if (path.endsWith("/custom-endpoint")) {
        attempts++;
        const posted = route.request().postDataJSON() as { api_key: string };
        secretsSent.push(posted.api_key);
        expect(route.request().headers()["x-local-console-csrf"]).toBe("fixture-csrf");
        if (attempts === 1) {
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              error: { code: "model_access_busy", message: "busy", retryable: false },
            }),
          });
          return;
        }
        mode = "configured";
        if (lostResponse) {
          await route.abort("failed");
          return;
        }
        body = { status: "configured", restart: "failed" };
      } else {
        await route.fulfill({ status: 404, body: "fixture unsupported" });
        return;
      }
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto("/console");
    await page.getByRole("button", { name: "Custom endpoint", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Base URL").fill("https://model.example.test/v1");
    await dialog.getByLabel("API key").fill("fixture-private-key");
    await dialog.getByRole("combobox", { name: "Model", exact: true }).fill("test-model");
    await dialog.getByRole("button", { name: "Save and restart" }).click();
    await expect(dialog.getByLabel("API key")).toHaveValue("");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("API key").fill("fixture-private-key");
    await dialog.getByRole("combobox", { name: "Model", exact: true }).fill("test-model");
    await dialog.getByRole("button", { name: "Save and restart" }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Custom endpoint", exact: true })).toHaveCount(0);
    if (!lostResponse)
      await expect(
        page.getByText("Model access saved. Start the project to continue."),
      ).toBeVisible();
    if (lostResponse)
      await expect(page.getByText("Model access updated", { exact: true })).toBeVisible();
    expect(secretsSent).toEqual(["fixture-private-key", "fixture-private-key"]);
    expect(
      await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
      ),
    ).not.toContain("fixture-private-key");
  });
}
