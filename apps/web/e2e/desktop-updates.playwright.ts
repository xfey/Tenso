import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createRelayAccountRef } from "@tutti/shared/ids";
import type { DesktopUpdateStage } from "../src/desktop.js";

for (const mode of ["native", "custom", "legacy", "browser"] as const) {
  test(`App update shortcut: ${mode}`, async ({ page }) => {
    const origin = "https://updates.tenso.test";
    let stage: DesktopUpdateStage = "none";
    let reads = 0;
    let updates = 0;
    let visible = false;
    let progress: number | undefined;
    let cancels = 0;
    let releaseFirstRead: (() => void) | undefined;
    await page.exposeFunction("updateFixture", async (request: { action: string }) => {
      if (request.action === "update_status") {
        const snapshot = stage;
        if (++reads === 1)
          await new Promise<void>((resolve) => {
            releaseFirstRead = resolve;
          });
        return {
          stage: snapshot,
          visible,
          progress,
          version: "0.2.0",
          can_cancel: ["checking", "downloading"].includes(snapshot),
        };
      }
      if (request.action === "perform_update") {
        updates++;
        return { requested: true };
      }
      if (request.action === "check_updates") {
        visible = true;
        stage = "checking";
        return { opened: true };
      }
      if (request.action === "dismiss_update") {
        visible = false;
        return { dismissed: true };
      }
      if (request.action === "cancel_update") {
        visible = false;
        stage = "none";
        cancels++;
        return { requested: true };
      }
      throw Error("fixture_unavailable");
    });
    await page.addInitScript(
      ({ mode }) => {
        localStorage.setItem("tenso.user-language", "zh-Hans");
        if (mode !== "browser")
          Object.defineProperty(window, "tensoDesktop", {
            value: {
              version: 1,
              capabilities:
                mode === "custom"
                  ? ["app_updates", "app_update_ui"]
                  : mode === "native"
                    ? ["app_updates"]
                    : [],
              request: (request: unknown) =>
                (
                  window as unknown as { updateFixture: (v: unknown) => Promise<unknown> }
                ).updateFixture(request),
            },
          });
      },
      { mode },
    );
    const accountRef = createRelayAccountRef();
    await page.route(
      (url) => [origin, "https://tenso.work"].includes(url.origin),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        const send = (body: unknown, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
        if (path === "/api/v1/me")
          return send({
            account: {
              account_ref: accountRef,
              email: "updates@example.test",
              display_name: "Alex Chen",
              profile_complete: true,
              avatar: { kind: "initials", initials: "AC", color: "green" },
            },
          });
        if (path === "/api/v1/account/projects") return send({ projects: [], truncated: false });
        if (path === "/api/v1/projects/recent") return send({ projects: [] });
        if (path.startsWith("/api/")) return send({ error: { code: "unavailable" } }, 503);
        const asset = /^\/assets\/[A-Za-z0-9_.-]+$/.test(path) ? path.slice(1) : "index.html";
        return route.fulfill({ path: fileURLToPath(new URL(`../dist/${asset}`, import.meta.url)) });
      },
    );
    await page.setViewportSize({ width: 1240, height: 820 });
    await page.clock.install();
    await page.goto(origin + "/projects");
    const footer = page.locator(".desktop-sidebar-footer");
    const account = footer.getByRole("button", { name: "账号：Alex Chen", exact: true });
    await expect(account).toBeVisible();
    const menu = footer.locator(".account-sidebar-menu");
    const update = menu.getByRole("button", { name: "重启并更新", exact: true });
    await expect(menu.locator(".account-sidebar-name")).toHaveText("Alex Chen");
    await expect(
      footer.locator(":scope > .desktop-nav-item").filter({ hasText: /更新|Update/ }),
    ).toHaveCount(0);
    await account.click();
    await expect(update).toHaveCount(0);
    const change = async (value: DesktopUpdateStage) => {
      stage = value;
      await page.evaluate(() => window.dispatchEvent(new Event("tenso-update-status-changed")));
    };
    if (!["native", "custom"].includes(mode)) {
      await change("ready");
      await page.clock.runFor(60_000);
      expect(reads).toBe(0);
      expect(updates).toBe(0);
      await expect(footer.getByRole("button", { name: "重启并更新" })).toHaveCount(0);
      return;
    }
    await expect.poll(() => reads).toBe(1);
    // A new native state arriving during the initial read must not be overwritten by it.
    await change("available");
    await expect(update).toBeVisible();
    releaseFirstRead!();
    await expect(update).toBeVisible();
    await expect(menu.locator(".overflow-menu-content > button")).toHaveText([
      "重启并更新",
      "余额",
      "设置",
      "退出登录",
    ]);
    const balance = menu.getByRole("button", { name: "余额", exact: true });
    const a = await balance.boundingBox(),
      u = await update.boundingBox();
    expect(u!.x).toBe(a!.x);
    expect(u!.height).toBe(a!.height);
    expect(u!.width).toBe(a!.width);
    await update.click();
    await expect.poll(() => updates).toBe(1);
    await expect(menu).not.toHaveAttribute("open", "");
    await account.click();
    await change("downloading");
    await expect(footer.getByRole("button", { name: "正在下载更新…" })).toBeDisabled();
    await change("ready");
    const restart = footer.getByRole("button", { name: "重启并更新" });
    await expect(restart).toBeEnabled();
    await page.screenshot({
      path: test.info().outputPath("update-shortcut-ready.png"),
      animations: "disabled",
    });
    await restart.click();
    await expect.poll(() => updates).toBe(2);
    await account.click();
    await change("waiting");
    await expect(footer.getByRole("button", { name: "等待项目完成…" })).toBeDisabled();
    const before = reads;
    await page.clock.runFor(60_000);
    expect(reads).toBe(before);
    await change("installing");
    await expect(footer.getByRole("button", { name: "正在更新 Tenso…" })).toBeDisabled();
    await change("none");
    await expect(restart).toHaveCount(0);
    await expect(update).toHaveCount(0);
    stage = "ready";
    await page.reload();
    await account.click();
    await expect(footer.getByRole("button", { name: "重启并更新" })).toBeVisible();
    if (mode === "custom") {
      await account.click();
      visible = true;
      await change("checking");
      const dialog = page.getByRole("dialog", { name: "更新 Tenso", exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
      await change("current");
      await expect(dialog.getByText("Tenso 已是最新版本。")).toBeVisible();
      await dialog
        .getByRole("button", { name: "Close", exact: true })
        .or(dialog.getByRole("button", { name: "关闭", exact: true }))
        .click();
      await expect(dialog).toHaveCount(0);
      expect(cancels).toBe(0);
      visible = true;
      await change("error");
      await expect(dialog.getByText("暂时无法更新 Tenso，请重试。")).toBeVisible();
      await dialog.getByRole("button", { name: "重试", exact: true }).click();
      await expect(dialog.getByText("正在检查更新…")).toBeVisible();
      await change("available");
      await dialog.getByRole("button", { name: "下载更新", exact: true }).click();
      await expect.poll(() => updates).toBe(3);
      progress = 43;
      await change("downloading");
      await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "43");
      await page.screenshot({
        path: test.info().outputPath("app-update-downloading.png"),
        animations: "disabled",
      });
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(cancels).toBe(1);
      visible = true;
      progress = undefined;
      await change("waiting");
      await expect(dialog.getByText("当前工作结束后，Tenso 将继续更新。")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "取消", exact: true })).toHaveCount(0);
      await change("unsupported");
      await expect(dialog.getByText("暂无适用于这台 Mac 的更新。")).toBeVisible();
    }
  });
}
