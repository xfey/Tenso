import { expect, test, type Page } from "@playwright/test";

type UpdateFixture = {
  status: "up_to_date" | "ready" | "blocked";
  can_update: boolean;
  reason_code?: "host_busy";
};

async function installLocalConsoleUpdateApi(
  page: Page,
  options: {
    update: UpdateFixture;
    disconnectStart?: boolean;
    completionFailures?: number;
  },
): Promise<{ postCount: () => number }> {
  let posts = 0;
  let update = {
    current_version: "0.1.61",
    latest_version: "0.1.62",
    ...options.update,
  };
  let completionAvailable = options.completionFailures !== undefined;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/local-console/v1/")) {
      await route.continue();
      return;
    }
    if (url.pathname === "/local-console/v1/session") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          csrf_token: "local-console-csrf",
          context_token: "local-console-context",
          expires_at: "2026-08-11T12:00:00.000Z",
        }),
      });
      return;
    }
    if (url.pathname === "/local-console/v1/bootstrap") {
      const packageUpdateCompletion = completionAvailable
        ? {
            source_version: "0.1.61",
            target_version: "0.1.62",
            restart_failure_count: options.completionFailures,
          }
        : undefined;
      completionAvailable = false;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          csrf_token: "local-console-csrf",
          version: "0.1.61",
          invocation: { source: "desktop" },
          platform: "darwin",
          folder_picker: "macos",
          ...(packageUpdateCompletion === undefined
            ? {}
            : { package_update_completion: packageUpdateCompletion }),
        }),
      });
      return;
    }
    if (url.pathname === "/local-console/v1/projects") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ projects: [] }),
      });
      return;
    }
    if (url.pathname === "/local-console/v1/package-update" && request.method() === "GET") {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(update) });
      return;
    }
    if (url.pathname === "/local-console/v1/package-update" && request.method() === "POST") {
      posts += 1;
      if (options.disconnectStart) {
        await route.abort("connectionreset");
        return;
      }
      update = {
        current_version: "0.1.61",
        latest_version: "0.1.62",
        status: "ready",
        can_update: true,
      };
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          current_version: "0.1.61",
          latest_version: "0.1.62",
          status: "updating",
          can_update: false,
          phase: "preparing",
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: "Unhandled Local Console mock route" });
  });
  return { postCount: () => posts };
}

test("starts a ready package update once and disables the action", async ({ page }) => {
  const api = await installLocalConsoleUpdateApi(page, {
    update: { status: "ready", can_update: true },
  });
  await page.goto("/console#access_token=local-console-access");

  const action = page.getByRole("button", { name: "Restart and Update" });
  await expect(action).toBeEnabled();
  await action.dblclick();

  await expect(page.getByRole("button", { name: "Updating…" })).toBeDisabled();
  await page.getByRole("button", { name: "Updating…" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("Preparing the update.");
  await expect(page.getByRole("tooltip")).toBeVisible();
  expect(api.postCount()).toBe(1);
});

test("keeps the package update action after a session-backed reload", async ({ page }) => {
  await installLocalConsoleUpdateApi(page, {
    update: { status: "ready", can_update: true },
  });
  await page.goto("/console#access_token=local-console-access");
  await expect(page.getByRole("button", { name: "Restart and Update" })).toBeEnabled();

  await page.reload();

  await expect(page.getByRole("button", { name: "Restart and Update" })).toBeEnabled();
});

test("shows an accessible disabled reason while a Host is busy", async ({ page }) => {
  await installLocalConsoleUpdateApi(page, {
    update: { status: "blocked", can_update: false, reason_code: "host_busy" },
  });
  await page.goto("/console#access_token=local-console-access");

  const action = page.getByRole("button", { name: "Restart and Update" });
  await expect(action).toBeDisabled();
  await expect(action).toHaveAttribute(
    "aria-describedby",
    "local-console-package-update-description",
  );
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeHidden();
  await action.hover();
  await expect(tooltip).toHaveText("Wait for active project work or questions to finish.");
  await expect(tooltip).toBeVisible();
  await page.locator(".project-center-header-action .tooltip-trigger").focus();
  await expect(tooltip).toBeVisible();
});

test("treats a start-time disconnect as an in-progress handoff", async ({ page }) => {
  const api = await installLocalConsoleUpdateApi(page, {
    update: { status: "ready", can_update: true },
    disconnectStart: true,
  });
  await page.goto("/console#access_token=local-console-access");
  await page.getByRole("button", { name: "Restart and Update" }).click();

  await expect(page.getByRole("button", { name: "Updating…" })).toBeDisabled();
  await expect(page.getByText("Update not started")).toHaveCount(0);
  expect(api.postCount()).toBe(1);
});

test("reports the bounded completion result from the new Console", async ({ page }) => {
  await installLocalConsoleUpdateApi(page, {
    update: { status: "up_to_date", can_update: false },
    completionFailures: 2,
  });
  await page.goto("/console#access_token=local-console-access");

  await expect(page.getByText("Tenso updated to 0.1.62")).toBeVisible();
  await expect(page.getByText("2 local projects could not restart.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Restart and Update" })).toHaveCount(0);

  await page.reload();
  await expect(page.getByText("Tenso updated to 0.1.62")).toHaveCount(0);
  await expect(page.getByText("2 local projects could not restart.")).toHaveCount(0);
});
