import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import {
  createRelayProjectRef,
  createRelayAccountRef,
  createJoinTokenRef,
  createPrefixedId,
  ID_PREFIXES,
  relayProjectRouteSegment,
} from "@tutti/shared/ids";
import type { ManagedAccountOverview } from "@tutti/api-client";
import type { ProjectInvitationChange, ProjectInvitations } from "@tutti/shared/schemas/api";

for (const native of [false, true])
  test(`Shared invitations work in ${native ? "App" : "browser"} and narrow layouts`, async ({
    page,
    browserName,
  }) => {
    const origin = "https://sharing.tenso.test",
      project = createRelayProjectRef(),
      accountRef = createRelayAccountRef(),
      peerRef = createRelayAccountRef();
    let owner = true,
      signedIn = true,
      forceMismatch = false;
    let sends = 0;
    const commands: string[] = [];
    const account = {
      account_ref: accountRef,
      email: "alex@example.test",
      display_name: "Alex",
      profile_complete: true,
      avatar: { kind: "initials", initials: "A", color: "green" },
    };
    const managed: ManagedAccountOverview = {
      delegations: [
        {
          delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
          grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
          installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
          relay_project_ref: project,
          project_name: "Field notes",
          surface: "standalone",
          created_at: "2026-10-20T00:00:00.000Z",
          state: "active",
          downstream_keys: "not_requested",
        },
      ],
      sessions: [],
      truncated: false,
    };
    const data: ProjectInvitations = {
      relay_project_ref: project,
      display_name: "Field notes",
      can_manage: true,
      email_enabled: true,
      link_needs_reset: false,
      link: null,
      emails: [],
    };
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(
      ({ native, accountRef, project }) => {
        sessionStorage.setItem(`tenso.created-invite:${accountRef}:${project}`, "1");
        if (native)
          Object.defineProperty(window, "tensoDesktop", {
            value: {
              version: 1,
              request: () => Promise.reject(new Error("Local Console isolated in sharing fixture")),
            },
          });
      },
      { native, accountRef, project },
    );
    await page.route(
      (url) => [origin, "https://tenso.work"].includes(url.origin),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        const send = (value: unknown, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
        if (path === "/api/v1/me")
          return signedIn ? send({ account }) : send({ error: { code: "unauthorized" } }, 401);
        if (path === "/api/v1/account/managed-access")
          return send(owner ? managed : { ...managed, delegations: [] });
        if (path === "/api/v1/account/managed-usage")
          return send({ state: "not_initialized", unit: "newapi_quota" });
        if (path === "/api/v1/auth/logout") {
          signedIn = false;
          return send({ status: "signed_out" });
        }
        if (path === "/api/v1/account/projects")
          return send({
            projects: [
              {
                relay_project_ref: project,
                display_name: "Field notes",
                surface: "standalone",
                role: owner ? "owner" : "member",
                host_status: "offline",
              },
            ],
            truncated: false,
          });
        if (path === "/api/v1/me/invitations") return send({invitations:[]});
        if (path.endsWith("/invitations")) {
          data.can_manage = owner;
          if (route.request().method() === "GET") return send(data);
          const { command_id, payload } = route.request().postDataJSON() as {
            command_id: string;
            payload: ProjectInvitationChange;
          };
          commands.push(command_id);
          if (payload.action === "ensure_link") {
            data.link = {
              invitation_ref: createJoinTokenRef(),
              url: `${origin}/join/token_test`,
              expires_at: "2027-01-01T00:00:00.000Z",
            };
          }
          if (payload.action === "send_email") {
            sends++;
            data.emails = [
              {
                invitation_ref: createJoinTokenRef(),
                email: payload.email,
                state: "sent",
                expires_at: "2027-01-01T00:00:00.000Z",
                can_resend: false,
              },
            ];
          }
          if (payload.action === "revoke") data.emails = [];
          return send({
            command_id,
            disposition: { kind: payload.action === "send_email" ? "queued" : "ready" },
          });
        }
        if (path.endsWith("/access")) {
          const self = {
            account_ref: accountRef,
            display_name: "Alex",
            role: owner ? "owner" : "member",
            state: "active",
            version: 0,
          };
          return send({
            relay_project_ref: project,
            display_name: "Field notes",
            surface: "standalone",
            self,
            members: [
              self,
              {
                account_ref: peerRef,
                display_name: "Collaborator with a deliberately long display name",
                role: owner ? "member" : "owner",
                state: "active",
                version: 0,
              },
            ],
            removed_members: [],
          });
        }
        if (
          path.startsWith("/join/") &&
          route.request().headers().accept?.includes("application/json")
        )
          return send({
            token_state: "valid",
            relay_project: {
              relay_project_ref: project,
              display_name: "Field notes",
              host_status: "offline",
            },
            ...(signedIn ? { account } : {}),
            next: { kind: signedIn && forceMismatch ? "email_mismatch" : "login_required" },
          });
        if (path.includes("/host/api/") || path.startsWith("/api/"))
          return send({ error: { code: "host_unavailable", message: "Fixture offline" } }, 503);
        const asset = /^\/assets\/[A-Za-z0-9_.-]+$/.test(path) ? path.slice(1) : "index.html";
        return route.fulfill({ path: fileURLToPath(new URL(`../dist/${asset}`, import.meta.url)) });
      },
    );
    await page.goto(`${origin}/projects/${relayProjectRouteSegment(project)}/settings`);
    const members = page.getByRole("list", { name: "Members", exact: true });
    const disableCredit = page.getByRole("button", { name: "Disable Tenso credit", exact: true });
    await expect(disableCredit.locator("svg.lucide-chevron-right")).toBeVisible();
    await disableCredit.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(members.getByText("(You)(Owner)", { exact: true })).toBeVisible();
    await expect(members.getByText("(Member)", { exact: true })).toHaveCount(0);
    const remove = members.getByRole("button", { name: "Remove", exact: true });
    await expect(remove.locator("svg.lucide-chevron-right")).toBeVisible();
    await remove.click();
    await expect(page.getByRole("region", { name: "Remove member", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("region", { name: "Remove member", exact: true })).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath(`members-${native ? "app" : "web"}.png`),
    });
    // Match the native window minimum; browsers also support phone widths.
    await page.setViewportSize({ width: native ? 800 : 390, height: 844 });
    await expect(remove).toBeVisible();
    expect(await members.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`members-${native ? "app" : "web"}-narrow.png`),
    });
    await page.setViewportSize({ width: 1280, height: 720 });
    if (native) {
      await page.evaluate(() => localStorage.setItem("tenso.user-language", "zh-Hans"));
      await page.reload();
      await expect(page.getByText("（你）（所有者）", { exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "停用 Tenso 额度", exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("members-app-zh.png") });
      await page.evaluate(() => localStorage.setItem("tenso.user-language", "en"));
      await page.reload();
    }
    await expect(page.locator(".project-created-invite")).toBeVisible();
    await page
      .locator(".project-created-invite")
      .getByRole("button", { name: "Invite", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Invite to Field notes", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Copy link", exact: true })).toBeEnabled();
    if (browserName === "chromium")
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await dialog.getByRole("button", { name: "Copy link", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
    if (browserName === "chromium")
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(data.link!.url);
    await dialog.getByRole("textbox").fill("friend@example.test");
    await dialog.getByRole("button", { name: "Send invite", exact: true }).click();
    await expect(dialog.getByText("Invitation sent", { exact: true })).toBeVisible();
    expect(sends).toBe(1);
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath(`invite-${native ? "app" : "web"}.png`),
    });
    await expect(dialog.getByRole("button", { name: "Reset link", exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(dialog.getByText("friend@example.test")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Copy link", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Project sharing Invite", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    for (const tab of ["settings", "worklist", "artifacts", "references", "skills"]) {
      await page.goto(`${origin}/projects/${relayProjectRouteSegment(project)}/${tab}`);
      await expect(page.locator(".desktop-toolbar")).toBeVisible();
      await expect(
        page.locator(".desktop-toolbar").getByRole("button", { name: "Invite", exact: true }),
      ).toHaveCount(0);
    }
    owner = false;
    await page.goto(`${origin}/projects/${relayProjectRouteSegment(project)}/settings`);
    await expect(members.getByText("(You)", { exact: true })).toBeVisible();
    await expect(members.getByText("(Owner)", { exact: true })).toBeVisible();
    await expect(members.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Project membership Leave project", exact: true }),
    ).toBeVisible();
    await page.goto(`${origin}/projects/${relayProjectRouteSegment(project)}/workspace`);
    const toolbarInvite = page
      .locator(".desktop-toolbar")
      .getByRole("button", { name: "Invite", exact: true });
    await expect(toolbarInvite).toHaveClass("desktop-icon-button");
    await expect(toolbarInvite).toHaveText("");

    await page
      .locator(".desktop-toolbar")
      .getByRole("button", { name: "Invite", exact: true })
      .click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Reset link", exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dialog.getByRole("button", { name: "Send invite", exact: true })).toBeVisible();
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({
      animations: "disabled",
      path: test.info().outputPath(`invite-${native ? "app" : "web"}-narrow.png`),
    });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    forceMismatch = true;
    await page.goto(`${origin}/join/email_invitation_fixture`);
    await expect(
      page.getByText("Sign in with the email address that received this invitation."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Switch account", exact: true }).click();
    await expect(page.getByRole("button", { name: "Send code", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    expect(new Set(commands).size).toBe(commands.length);
  });
