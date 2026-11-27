import { expect, test, type Page } from "@playwright/test";
import { createPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import type {
  AccountProjects,
  ManagedAccountOverview,
  ManagedAccountUsage,
} from "@tutti/api-client";

async function accountFixture(page: Page) {
  const ids = {
    delegation: createPrefixedId(ID_PREFIXES.hostDelegation),
    grant: createPrefixedId(ID_PREFIXES.projectModelGrant),
    installation: createPrefixedId(ID_PREFIXES.hostInstallation),
    project: createPrefixedId(ID_PREFIXES.relayProject),
    standalone: createPrefixedId(ID_PREFIXES.relayProject),
    offline: createPrefixedId(ID_PREFIXES.relayProject),
    browser: createPrefixedId(ID_PREFIXES.relayAccountSession),
  };
  const created = "2026-09-14T00:00:00.000Z";
  const overview: ManagedAccountOverview = {
    delegations: [
      {
        delegation_ref: ids.delegation,
        grant_ref: ids.grant,
        installation_ref: ids.installation,
        relay_project_ref: ids.project,
        project_name: "Design team",
        surface: "feishu",
        created_at: created,
        state: "active",
        downstream_keys: "not_requested",
      },
    ],
    sessions: [
      {
        session_ref: ids.browser,
        current: false,
        created_at: created,
        expires_at: "2026-10-14T00:00:00.000Z",
      },
    ],
    truncated: false,
  };
  const projects: AccountProjects = {
    projects: [
      {
        relay_project_ref: ids.project,
        display_name: "Design team",
        surface: "feishu",
        role: "owner",
        host_status: "online",
      },
      {
        relay_project_ref: ids.standalone,
        display_name: "Website",
        surface: "standalone",
        role: "member",
        host_status: "online",
      },
      {
        relay_project_ref: ids.offline,
        display_name: "Notes",
        surface: "standalone",
        role: "owner",
        host_status: "offline",
      },
    ],
    truncated: false,
  };
  const state = {
    signedIn: true,
    stale: false,
    usageError: false,
    usage: {
      state: "ready",
      remaining: 120000,
      used: 400,
      request_count: 2,
      unit: "newapi_quota",
    } as ManagedAccountUsage,
    commands: [] as { command_id: string; target: { kind: string; ref: string } }[],
    sessions: [] as string[],
  };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/v1/me")
      return state.signedIn
        ? send({
            account: {
              account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
              email: "ada@example.test",
              display_name: "Ada",
              profile_complete: true,
              avatar: { kind: "initials", initials: "AD", color: "green" },
            },
          })
        : send({ error: { code: "unauthorized", message: "Login required" } }, 401);
    if (path === "/api/v1/me/profile")
      return send({
        version: 0,
        display_name: "Ada",
        avatar: { kind: "initials", initials: "AD", color: "green" },
        can_upload_avatar: false,
        notifications_enabled: false,
      });
    if (path === "/api/v1/me/invitations") return send({ invitations: [] });
    if (path === "/api/v1/me/notifications") return send({ notifications: [] });
    if (path === "/api/v1/account/credit-history")
      return send({
        from: new Date().toISOString(),
        to: new Date().toISOString(),
        as_of: new Date().toISOString(),
        total_microcredits: 0,
        request_count: 0,
        projects: [],
        entries: [],
        next_offset: null,
      });
    if (path === "/api/v1/account/projects") return send(projects);
    if (path === "/api/v1/account/payments")
      return send({
        enabled: false,
        offers: [],
        orders: [],
        has_more: false,
        server_time: new Date().toISOString(),
      });
    if (path === "/api/v1/account/managed-access") return send(overview);
    if (path === "/api/v1/account/managed-usage")
      return state.usageError
        ? send({ error: { code: "usage_unavailable", request_id: "treq_usage_fixture" } }, 503)
        : send(state.usage);
    if (path === "/api/v1/managed-projects/revoke") {
      const body = route.request().postDataJSON() as (typeof state.commands)[number];
      state.commands.push(body);
      if (state.stale)
        return send(
          { error: { code: "authority_target_not_found", request_id: "treq_revoke_fixture" } },
          403,
        );
      overview.delegations[0]!.state = "revoked";
      overview.delegations[0]!.downstream_keys = "pending";
      return send({ state: "revoked", downstream_keys: "not_reconciled" });
    }
    if (path === "/api/v1/account/revoke-session") {
      expect(route.request().postDataJSON()).toEqual({ session_ref: ids.browser });
      state.sessions.push(ids.browser);
      overview.sessions = [];
      return send({ state: "revoked" });
    }
    if (path === "/api/v1/auth/logout") {
      state.signedIn = false;
      return send({ state: "signed_out" });
    }
    return send({}, 404);
  });
  return { ids, overview, projects, state };
}

test("unified projects home, legacy credits entry and compact responsive panels", async ({
  page,
}) => {
  await accountFixture(page);
  await page.goto("/account");
  await expect(page).toHaveURL(/\/projects\?panel=credits$/u);
  const credits = page.getByRole("region", { name: "Credits", exact: true });
  await expect(credits.locator(".account-credit-balance")).toContainText("120,000");
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("credits-desktop.png"),
    fullPage: true,
  });
  await page.goto("/projects");
  await expect(page).toHaveURL(/\/projects$/u);
  const nav = page.locator(".desktop-project-navigation");
  await expect(nav.getByRole("button", { name: "Design team", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Website", exact: true })).toBeVisible();
  await nav.locator(".desktop-sidebar-stopped summary").click();
  await expect(nav.getByRole("button", { name: "Notes", exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/u);
  await expect(page.getByRole("region", { name: "Model access", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Disable Tenso credit" })).toHaveCount(0);
  await page
    .locator(".desktop-sidebar-footer")
    .getByRole("button", { name: "Account: Ada", exact: true })
    .click();
  await page
    .locator(".account-sidebar-menu")
    .getByRole("button", { name: "Settings", exact: true })
    .click();
  await page
    .locator(".desktop-settings-content")
    .getByRole("button", { name: /^Account/ })
    .click();
  const settings = page.getByRole("region", { name: "Account", exact: true });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Disable Tenso credit" })).not.toBeVisible();
  await settings.locator("summary").filter({ hasText: "Security" }).click();
  await expect(settings.getByRole("button", { name: "Disable Tenso credit" })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({
      path: test.info().outputPath(`account-security-${width}.png`),
      fullPage: true,
    });
  }
});

test("project credit revocation retains precise authority, retry identity and downstream confirmation", async ({
  page,
}) => {
  const f = await accountFixture(page);
  f.state.stale = true;
  f.overview.delegations.push({
    ...f.overview.delegations[0]!,
    delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
  });
  await page.goto("/projects");
  await page
    .locator(".desktop-project-navigation")
    .getByRole("button", { name: "Design team", exact: true })
    .click();
  const section = page.getByRole("region", { name: "Model access", exact: true });
  await expect(section.getByRole("button", { name: "Disable Tenso credit" })).toHaveCount(1);
  await page.screenshot({
    animations: "disabled",
    path: test.info().outputPath("project-details.png"),
    fullPage: true,
  });
  await section.getByRole("button", { name: "Disable Tenso credit" }).click();
  const dialog = page.getByRole("dialog");
  expect(f.state.commands).toHaveLength(0);
  await expect(dialog).toContainText("Files and membership stay intact");
  await dialog.getByRole("button", { name: "Confirm disable" }).click();
  await expect(page.getByText(/treq_revoke_fixture/u)).toBeHidden();
  await expect(page.getByText("Could not revoke access", { exact: true })).toBeVisible();
  await expect(page.getByText("Change not confirmed", { exact: true })).toHaveCount(0);
  f.state.stale = false;
  f.overview.delegations.pop();
  await dialog.getByRole("button", { name: "Confirm disable" }).click();
  await expect(section.getByText("Disabling…", { exact: true }).first()).toBeVisible();
  expect(f.state.commands[0]).toEqual(f.state.commands[1]);
  expect(f.state.commands[0]!.target).toEqual({ kind: "grant", ref: f.ids.grant });
  f.overview.delegations[0]!.downstream_keys = "confirmed";
  await expect(section.getByText("Disabled", { exact: true }).first()).toBeVisible({
    timeout: 10000,
  });
  await expect(section.getByRole("button", { name: "Disable Tenso credit" })).toHaveCount(0);
});

test("computer and browser controls stay secondary and target exact records", async ({ page }) => {
  const f = await accountFixture(page);
  await page.goto("/projects?panel=account");
  const dialog = page.getByRole("dialog");
  const settings = page.getByRole("region", { name: "Account", exact: true });
  await settings.locator("summary").filter({ hasText: "Security" }).click();
  await settings.getByRole("button", { name: "Disable Tenso credit" }).click();
  await expect(dialog).toContainText("Disable this computer’s Tenso credit?");
  await dialog.getByRole("button", { name: "Confirm disable" }).click();
  await expect.poll(() => f.state.commands.length).toBe(1);
  expect(f.state.commands[0]!.target).toEqual({ kind: "installation", ref: f.ids.installation });
  await settings.getByRole("button", { name: "Sign out", exact: true }).first().click();
  await expect(dialog).toContainText("Sign out this browser?");
  await dialog.getByRole("button", { name: "Sign out browser" }).click();
  await expect.poll(() => f.state.sessions).toEqual([f.ids.browser]);
});

test("unavailable and absent credit never become fake zero; sign-out clears private panels", async ({
  page,
}) => {
  const f = await accountFixture(page);
  f.state.usageError = true;
  await page.goto("/projects?panel=credits");
  const dialog = page.getByRole("region", { name: "Credits", exact: true });
  await expect(dialog).toContainText("Credit could not be loaded");
  await expect(dialog).not.toContainText("Project creation");
  await dialog.getByText("Diagnostic details", { exact: true }).click();
  await expect(dialog.getByText(/treq_usage_fixture/u)).toBeVisible();
  await expect(dialog.getByText("Available test credit")).toHaveCount(0);
  f.state.usageError = false;
  f.state.usage = {
    state: "ready",
    remaining: -12,
    used: 120012,
    request_count: 9,
    unit: "newapi_quota",
  };
  await dialog.getByRole("button", { name: "Refresh" }).click();
  await expect(dialog.locator(".account-credit-balance")).toContainText("-12");
  f.state.usage = { state: "not_initialized", unit: "newapi_quota" };
  await dialog.getByRole("button", { name: "Refresh" }).click();
  await expect(dialog.getByText("No Tenso credit yet.")).toBeVisible();

  await page
    .locator(".desktop-sidebar-footer")
    .getByRole("button", { name: "Account: Ada", exact: true })
    .click();
  await page
    .locator(".account-sidebar-menu")
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
  await expect(page.locator(".desktop-sidebar")).toHaveCount(0);
  await expect(page.getByText("ada@example.test")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
