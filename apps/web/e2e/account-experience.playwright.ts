import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import {
  createRelayAccountRef,
  createRelayProjectRef,
  createJoinTokenRef,
  createPaymentOrderRef,
} from "@tutti/shared/ids";
import { CREDIT_PRICING_VERSION } from "@tutti/shared/utils";
import type {
  AccountProfile,
  AccountInvitations,
  AccountProfileChange,
  AccountInvitationChange,
  AccountNotifications,
} from "@tutti/shared/schemas/api";

const output = fileURLToPath(
  new URL("../../../.tutti-dev/account-settings-review/", import.meta.url),
);
mkdirSync(output, { recursive: true });
for (const mode of ["App", "browser", "browser-denied", "browser-dismissed"] as const)
  test(`Account experience: ${mode}`, async ({ page, context }) => {
    const native = mode === "App";
    const permissionResult =
      mode === "browser-denied" ? "denied" : mode === "browser-dismissed" ? "default" : "granted";
    const origin = "https://account.tenso.test",
      accountRef = createRelayAccountRef(),
      project = createRelayProjectRef(),
      second = createRelayProjectRef();
    let profile: AccountProfile = {
      version: 0,
      display_name: "Shawn Fey",
      avatar: { kind: "initials", initials: "SF", color: "green" },
      can_upload_avatar: true,
      notifications_enabled: true,
    };
    let invitations: AccountInvitations = {
      invitations: [
        {
          invitation_ref: createJoinTokenRef(),
          project_ref: createRelayProjectRef(),
          project_name: "城市漫游 · 摄影集",
          inviter_name: "Mina",
          expires_at: new Date(Date.now() + 86400000).toISOString(),
        },
        {
          invitation_ref: createJoinTokenRef(),
          project_ref: createRelayProjectRef(),
          project_name: "周末旅行计划",
          inviter_name: "Alex",
          expires_at: new Date(Date.now() + 86400000).toISOString(),
        },
      ],
    };
    let renews = 0,
      historyReads = 0,
      uploads = 0,
      delivered = 0,
      permissionRequests = 0;
    let signedIn = true;
    let signOutRequests = 0;
    let notices: AccountNotifications = { notifications: [] };
    await context.exposeFunction("recordAccountNotice", () => {
      delivered++;
    });
    await context.exposeFunction("recordPermissionRequest", () => {
      permissionRequests++;
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await context.addInitScript(
      ({ native, accountRef, permissionResult }) => {
        localStorage.setItem("tenso.user-language", "zh-Hans");
        Object.defineProperty(window, "Notification", {
          value: class {
            static permission =
              localStorage.getItem("fixture-notification-permission") ?? "default";
            static requestPermission() {
              if (!navigator.userActivation.isActive) throw new Error("Missing user activation");
              void (
                window as unknown as { recordPermissionRequest: () => Promise<void> }
              ).recordPermissionRequest();
              this.permission = permissionResult;
              localStorage.setItem("fixture-notification-permission", permissionResult);
              window.dispatchEvent(new Event("focus"));
              return Promise.resolve(permissionResult);
            }
            constructor() {
              void (
                window as unknown as { recordAccountNotice: () => Promise<void> }
              ).recordAccountNotice();
            }
            close() {}
          },
          configurable: true,
        });
        if (native)
          Object.defineProperty(window, "tensoDesktop", {
            value: {
              version: 1,
              capabilities: ["app_settings", "notifications"],
              request: async (input: { action: string; path?: string; body?: string }) => {
                await Promise.resolve();
                if (input.action === "console_entry")
                  return {
                    access_url: "http://127.0.0.1:49800/console#access_token=" + "a".repeat(43),
                  };
                if (input.action === "app_settings")
                  return {
                    version: "0.1.162",
                    build: "116201",
                    open_at_login: true,
                    login_approval_required: false,
                    can_check_updates: true,
                  };
                if (input.action === "notification_permission") return "granted";
                if (input.action === "show_notification") {
                  void (
                    window as unknown as { recordAccountNotice: () => Promise<void> }
                  ).recordAccountNotice();
                  return {};
                }
                if (input.action === "notification_account") return { updated: true };
                if (input.action === "console_request") {
                  const request = input.body ? (JSON.parse(input.body) as { path?: string }) : {};
                  const data =
                    input.path === "/session"
                      ? { bridge_token: "b".repeat(43) }
                      : input.path === "/account"
                        ? { access_token: "c".repeat(43) }
                        : request.path === "/bootstrap"
                          ? {
                              csrf_token: "fixture",
                              default_projects_directory: "/Users/demo/Tenso",
                              version: "0.1.162",
                              platform: "darwin",
                              folder_picker: "macos",
                              account_gate: { status: "ready", account_ref: accountRef },
                              invocation: {
                                source: "desktop",
                                current_directory: "/Users/demo/Tenso",
                              },
                            }
                          : request.path === "/projects"
                            ? { projects: [] }
                            : {};
                  return { status: 200, body: JSON.stringify(data) };
                }
                return {};
              },
            },
          });
      },
      { native, accountRef, permissionResult },
    );
    await context.route(
      (url) => [origin, "https://tenso.work"].includes(url.origin),
      async (route) => {
        const url = new URL(route.request().url()),
          path = url.pathname;
        const send = (body: unknown, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
        const account = {
          account_ref: accountRef,
          email: "shawn@example.test",
          display_name: profile.display_name,
          profile_complete: true,
          avatar: profile.avatar,
        };
        if (path === "/api/v1/me")
          return signedIn ? send({ account }) : send({ error: { code: "unauthorized" } }, 401);
        if (path === "/api/v1/auth/logout") {
          signOutRequests++;
          signedIn = false;
          return send({ state: "signed_out" });
        }
        if (path === "/api/v1/auth/session/renew") {
          renews++;
          return send({ account });
        }
        if (path === "/api/v1/local-console/account-handoffs") return send({});
        if (path === "/api/v1/me/profile") {
          if (route.request().method() === "PATCH") {
            const p = (route.request().postDataJSON() as { payload: AccountProfileChange }).payload;
            if (p.expected_version !== profile.version)
              return send({ error: { code: "account_profile_changed" } }, 409);
            if (p.action === "name") profile = { ...profile, display_name: p.display_name };
            if (p.action === "avatar") {
              uploads++;
              profile = {
                ...profile,
                avatar: {
                  kind: "image",
                  initials: "SF",
                  color: "green",
                  image_url: "data:image/png;base64," + p.image_base64,
                },
              };
            }
            if (p.action === "remove_avatar")
              profile = {
                ...profile,
                avatar: { kind: "initials", initials: "SF", color: "green" },
              };
            if (p.action === "notifications")
              profile = { ...profile, notifications_enabled: p.enabled };
            profile.version++;
          }
          return send(profile);
        }
        if (path === "/api/v1/me/invitations") {
          if (route.request().method() === "POST") {
            const payload = (route.request().postDataJSON() as { payload: AccountInvitationChange })
              .payload;
            const invite = invitations.invitations.find(
              (i) => i.invitation_ref === payload.invitation_ref,
            )!;
            invitations = { invitations: invitations.invitations.filter((i) => i !== invite) };
            return send({
              kind: payload.action === "ignore" ? "ignored" : "joined",
              project_ref: invite.project_ref,
            });
          }
          return send(invitations);
        }
        if (path === "/api/v1/me/notifications") return send(notices);
        if (path === "/api/v1/account/projects")
          return send({
            projects: [
              {
                relay_project_ref: project,
                surface: "standalone",
                role: "owner",
                display_name: "摄影札记",
                host_status: "online",
              },
              {
                relay_project_ref: second,
                surface: "standalone",
                role: "member",
                display_name: "工作室网站",
                host_status: "offline",
              },
            ],
            truncated: false,
          });
        if (path === "/api/v1/account/managed-access")
          return send({ delegations: [], sessions: [], truncated: false });
        if (path === "/api/v1/account/managed-usage")
          return send({
            state: "ready",
            unit: "newapi_quota",
            remaining: 815000000,
            used: 185000000,
            request_count: 138,
            credits: {
              pricing_version: CREDIT_PRICING_VERSION,
              funding: "mixed",
              remaining_microcredits: 815000000,
              used_microcredits: 185000000,
              recent: [],
              has_more: false,
            },
          });
        if (path === "/api/v1/account/payments")
          return send({
            enabled: true,
            server_time: new Date().toISOString(),
            offers: [2000, 5000, 10000].map((amount) => ({
              amount_fen: amount,
              microcredits: amount * 1000000,
            })),
            orders: [],
            has_more: false,
          });
        if (path.includes("payments"))
          return send({
            enabled: true,
            server_time: new Date().toISOString(),
            offers: [2000, 5000, 10000].map((amount) => ({
              amount_fen: amount,
              microcredits: amount * 1000000,
            })),
            orders: [
              {
                order_ref: createPaymentOrderRef(),
                amount_fen: 2000,
                microcredits: 2000000000,
                status: "credited",
                created_at: new Date(Date.now() - 86400000).toISOString(),
                expires_at: new Date().toISOString(),
                payment_url: null,
              },
            ],
            has_more: false,
          });
        if (path === "/api/v1/account/credit-history") {
          historyReads++;
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const emptyProject = url.searchParams.get("project_ref") === second;
          return send({
            from: url.searchParams.get("from"),
            to: url.searchParams.get("to"),
            as_of: new Date().toISOString(),
            total_microcredits: 185000000,
            request_count: 138,
            projects: [
              {
                project_ref: project,
                project_name: "摄影札记",
                microcredits: 128000000,
                request_count: 92,
              },
              {
                project_ref: second,
                project_name: "工作室网站",
                microcredits: 57000000,
                request_count: 46,
              },
            ],
            entries: Array.from({ length: emptyProject ? 0 : offset ? 2 : 4 }, (_, i) => ({
              entry_ref: `usage-${offset + i}`,
              occurred_at: new Date(Date.now() - (i + offset + 1) * 3600000).toISOString(),
              project_ref: project,
              model: "deepseek-v4-1-flash",
              microcredits: 850000 + i * 100000,
              input_tokens: 3240,
              output_tokens: 1650,
            })),
            next_offset: emptyProject || offset ? null : 50,
          });
        }
        if (path.startsWith("/api/") || path.includes("/host/"))
          return send({ error: { code: "fixture_unavailable" } }, 503);
        const asset = /^\/assets\/[A-Za-z0-9_.-]+$/.test(path) ? path.slice(1) : "index.html";
        return route.fulfill({ path: fileURLToPath(new URL(`../dist/${asset}`, import.meta.url)) });
      },
    );
    await page.setViewportSize({ width: 1240, height: 820 });
    await page.goto(origin + "/projects?panel=account");
    await expect(page.getByRole("button", { name: "编辑资料", exact: true })).toBeVisible();
    await expect(page.getByText("城市漫游 · 摄影集", { exact: true })).toBeVisible();
    await expect(page.getByText("815 Credits", { exact: true })).toBeVisible();
    await expect(page.getByText("保持登录", { exact: true })).toHaveCount(0);
    await expect(page.locator(".desktop-settings-section").last()).toHaveCSS(
      "border-bottom-width",
      "0px",
    );
    await page.screenshot({
      animations: "disabled",
      path: `${output}/${mode}-account.png`,
    });
    const avatarMenu = page.locator(".account-sidebar-menu");
    await avatarMenu.locator("summary").click();
    await expect(avatarMenu.locator(".overflow-menu-content > button")).toHaveText([
      "余额",
      "设置",
      "退出登录",
    ]);
    const triggerBox = await avatarMenu.locator("summary").boundingBox();
    const menuBox = await avatarMenu.locator(".overflow-menu-content").boundingBox();
    expect(menuBox!.y + menuBox!.height).toBeLessThan(triggerBox!.y);
    await page.screenshot({ animations: "disabled", path: `${output}/${mode}-avatar-menu.png` });
    await page.keyboard.press("Escape");
    await expect(avatarMenu).not.toHaveAttribute("open", "");
    await expect(avatarMenu.locator("summary")).toBeFocused();
    await avatarMenu.locator("summary").click();
    await page.getByRole("button", { name: "编辑资料", exact: true }).click();
    await expect(avatarMenu).not.toHaveAttribute("open", "");
    if (!native) await expect.poll(() => permissionRequests).toBe(1);
    expect(profile.version).toBe(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.locator(".failure-notice")).toHaveCount(0);
    await page.getByLabel("昵称", { exact: true }).fill("Shawn");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("button", { name: "Shawn", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "编辑资料", exact: true }).click();
    const png = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 400;
      c.height = 300;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#2c6b59";
      ctx.fillRect(0, 0, 400, 300);
      ctx.fillStyle = "#e8dcc6";
      ctx.beginPath();
      ctx.arc(280, 80, 38, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = "#a0b69a";
      ctx.beginPath();
      ctx.moveTo(0, 260);
      ctx.lineTo(170, 80);
      ctx.lineTo(400, 300);
      ctx.lineTo(0, 300);
      ctx.fill();
      return c.toDataURL().split(",")[1]!;
    });
    await page.locator('input[type="file"]').setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
    await expect(page.getByRole("dialog", { name: "调整头像" })).toBeVisible();
    if (native)
      await page.screenshot({ animations: "disabled", path: `${output}/avatar-crop.png` });
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(() => uploads).toBe(1);
    await page.getByRole("button", { name: "忽略", exact: true }).first().click();
    await expect(page.getByText("城市漫游 · 摄影集", { exact: true })).toHaveCount(0);
    await avatarMenu.locator("summary").click();
    await avatarMenu.getByRole("button", { name: "余额", exact: true }).click();
    await expect(page.getByText("按项目", { exact: true })).toBeVisible();
    await page.screenshot({
      animations: "disabled",
      path: `${output}/${mode}-credits.png`,
    });
    await page.getByRole("button", { name: "加载更多", exact: true }).click();
    await expect(page.locator(".account-credit-detail")).toHaveCount(6);
    expect(historyReads).toBe(2);
    await page.getByRole("button", { name: /工作室网站.*Credits/ }).click();
    await expect(page.locator(".account-credit-detail")).toHaveCount(0);
    await page.getByRole("button", { name: "全部项目", exact: true }).click();
    await expect(page.locator(".account-credit-detail")).toHaveCount(6);
    await avatarMenu.locator("summary").click();
    await page
      .locator(".account-sidebar-actions")
      .getByRole("button", { name: "设置", exact: true })
      .click();
    await expect(page.getByRole("switch", { name: "项目通知", exact: true })).toBeChecked();
    await page.locator(".desktop-settings-content").getByRole("button", { name: /^账号/ }).click();
    await expect(page.getByRole("button", { name: "编辑资料", exact: true })).toBeVisible();
    await expect(page.getByText("待处理邀请", { exact: true })).toBeVisible();
    await avatarMenu.locator("summary").click();
    await avatarMenu.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.getByText("此设备", { exact: true })).toHaveCount(0);
    await expect(page.getByText("浏览器通知需保持 Tenso 页面打开。", { exact: true })).toHaveCount(
      0,
    );
    await page.screenshot({
      animations: "disabled",
      path: `${output}/${mode}-settings.png`,
    });
    await page.getByRole("switch", { name: "项目通知", exact: true }).click();
    await expect.poll(() => profile.notifications_enabled).toBe(false);
    expect(renews).toBe(1);
    await page.getByRole("switch", { name: "项目通知", exact: true }).click();
    await expect.poll(() => profile.notifications_enabled).toBe(true);
    await expect(page.locator(".failure-notice")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /开启通知/ })).toHaveCount(0);
    const otherTab = native ? null : await context.newPage();
    if (otherTab) {
      await otherTab.goto(origin + "/projects?panel=settings");
      await expect(otherTab.getByRole("switch", { name: "项目通知", exact: true })).toBeChecked();
    }
    notices = {
      notifications: [
        {
          notification_ref: "fixture-done-1",
          project_ref: project,
          project_name: "摄影札记",
          kind: "completed",
          occurred_at: new Date().toISOString(),
        },
      ],
    };
    await Promise.all([page.reload(), otherTab?.reload()]);
    await expect.poll(() => delivered).toBe(permissionResult === "granted" ? 1 : 0);
    await page.reload();
    await expect(page.getByRole("switch", { name: "项目通知", exact: true })).toBeVisible();
    expect(delivered).toBe(permissionResult === "granted" ? 1 : 0);
    if (!native) expect(permissionRequests).toBe(1);
    await otherTab?.close();

    if (!native) {
      await page.goto(origin + "/projects?panel=account");
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole("button", { name: "编辑资料", exact: true })).toBeVisible();
      await page.screenshot({ animations: "disabled", path: `${output}/mobile-account.png` });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
      await avatarMenu.locator("summary").click();
      await page
        .locator(".account-sidebar-actions")
        .getByRole("button", { name: "设置", exact: true })
        .click();
      await expect(page.getByRole("switch", { name: "项目通知", exact: true })).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1240, height: 820 });
    await avatarMenu.locator("summary").click();
    await avatarMenu.getByRole("button", { name: "退出登录", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "邮箱", exact: true })).toBeVisible();
    await expect(page.locator(".desktop-sidebar")).toHaveCount(0);
    expect(signOutRequests).toBe(1);
    expect(errors).toEqual([]);
  });
