import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRelayAccountRef, createPaymentOrderRef } from "@tutti/shared/ids";
import type { PaymentOrder } from "@tutti/shared/schemas/api";

for (const mode of ["desktop", "browser", "mobile"] as const) {
  test(`Credit top-up ${mode}: explicit purchase, browser payment, receipt and integer balance`, async ({
    page,
  }) => {
    const origin = "https://payments.tenso.test",
      accountRef = createRelayAccountRef();
    const orders: PaymentOrder[] = [];
    let creations = 0,
      credited = false,
      usageUnavailable = false,
      usageReads = 0,
      orderReads = 0,
      failOpen = false;
    const opened: string[] = [];
    await page.exposeFunction("openPaymentFixture", (message: { action: string; url?: string }) => {
      if (failOpen) throw new Error("fixture_open_failed");
      if (message.action === "open_external" && message.url) opened.push(message.url);
      return {};
    });
    await page.addInitScript(
      ({ desktop }) => {
        localStorage.setItem("tenso.user-language", "zh-Hans");
        if (desktop)
          Object.defineProperty(window, "tensoDesktop", {
            value: {
              version: 1,
              capabilities: [],
              request: (value: unknown) =>
                (
                  window as unknown as { openPaymentFixture: (v: unknown) => Promise<unknown> }
                ).openPaymentFixture(value),
            },
          });
      },
      { desktop: mode === "desktop" },
    );
    // All API/asset traffic is intercepted. No partner, model, real account or local Host calls.
    await page.route(
      (url) => [origin, "https://tenso.work"].includes(url.origin),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        const send = (data: unknown, status = 200) =>
          route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
        if (path === "/api/v1/me")
          return send({
            account: {
              account_ref: accountRef,
              email: "payment@example.test",
              display_name: "Payment tester",
              profile_complete: true,
              avatar: { kind: "initials", initials: "PT", color: "green" },
            },
          });
        if (path === "/api/v1/account/projects") return send({ projects: [], truncated: false });
        if (path === "/api/v1/projects/recent") return send({ projects: [] });
        if (path === "/api/v1/account/managed-access")
          return send({ delegations: [], sessions: [], truncated: false });
        if (path === "/api/v1/account/managed-usage") {
          if (usageUnavailable) return send({ error: { code: "service_unavailable" } }, 503);
          usageReads++;
          const balance = credited ? 2_119_987_654 : 119_987_654;
          return send({
            state: "ready",
            unit: "newapi_quota",
            remaining: balance,
            used: 12345,
            request_count: 1,
            credits: {
              pricing_version: "tenso-credit-20261013",
              funding: "mixed",
              remaining_microcredits: balance,
              used_microcredits: 12345,
              recent: [],
              has_more: false,
            },
          });
        }
        if (path === "/api/v1/account/payments" && route.request().method() === "POST") {
          creations++;
          const body = route.request().postDataJSON() as { amount_fen: number };
          const now = Date.now();
          const row: PaymentOrder = {
            order_ref: createPaymentOrderRef(),
            amount_fen: body.amount_fen as 2000,
            microcredits: body.amount_fen * 1_000_000,
            status: "pending",
            created_at: new Date(now).toISOString(),
            expires_at: new Date(now + 20 * 60_000).toISOString(),
            paid_at: null,
            credited_at: null,
            payment_url: "https://openapi.alipay.com/gateway.do?test=fixture-signed-link",
          };
          orders.unshift(row);
          return send(row);
        }
        if (path === "/api/v1/account/payments")
          return send({
            enabled: true,
            offers: [2000, 5000, 10000].map((amount_fen) => ({
              amount_fen,
              microcredits: amount_fen * 1_000_000,
            })),
            orders,
            has_more: false,
            server_time: new Date().toISOString(),
          });
        if (path.startsWith("/api/v1/account/payments/")) {
          orderReads++;
          return send(
            orders.find((row) => path.endsWith(row.order_ref)) ?? {
              error: { code: "payment_order_not_found" },
            },
            orders.some((row) => path.endsWith(row.order_ref)) ? 200 : 404,
          );
        }
        if (path.startsWith("/api/")) return send({ error: { code: "unavailable" } }, 503);
        const asset = /^\/assets\/[A-Za-z0-9_.-]+$/.test(path) ? path.slice(1) : "index.html";
        return route.fulfill({ path: fileURLToPath(new URL(`../dist/${asset}`, import.meta.url)) });
      },
    );
    await page.route("https://fonts.googleapis.com/**", (route) =>
      route.fulfill({ contentType: "text/css", body: "" }),
    );
    await page
      .context()
      .route("https://openapi.alipay.com/**", (route) =>
        route.fulfill({ contentType: "text/html", body: "Payment fixture" }),
      );
    await page.setViewportSize(
      mode === "mobile" ? { width: 390, height: 844 } : { width: 1200, height: 820 },
    );
    await page.goto(origin + "/projects?panel=credits");
    const dialog = page.getByRole("region", { name: "额度", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "¥0.10 10 Credits", exact: true })).toHaveCount(
      0,
    );
    await expect(
      dialog.getByRole("button", { name: "¥20 2,000 Credits", exact: true }),
    ).toBeVisible();
    expect(creations).toBe(0);
    await expect(dialog.locator(".account-credit-balance")).toContainText("119");
    await dialog.getByRole("button", { name: "¥20 2,000 Credits", exact: true }).click();
    expect(creations).toBe(1);
    const pay =
      mode === "desktop"
        ? dialog.getByRole("button", { name: "支付宝付款" })
        : dialog.getByRole("link", { name: "支付宝付款" });
    await expect(pay).toBeVisible();
    if (mode === "desktop") {
      failOpen = true;
      await pay.click();
      await expect(pay).toBeVisible();
      await expect(dialog.getByRole("button", { name: "我已付款" })).toHaveCount(0);
      expect(opened).toEqual([]);
      failOpen = false;
      await pay.click();
      await expect.poll(() => opened.length).toBe(1);
      expect(opened[0]).toBe(orders[0]!.payment_url);
    } else {
      await expect(pay).toHaveAttribute("href", orders[0]!.payment_url!);
      await expect(pay).toHaveAttribute("target", "_blank");
      const popup = page.waitForEvent("popup");
      await pay.click();
      await (await popup).close();
    }
    await expect(pay).toHaveCount(0);
    const paidButton = dialog.getByRole("button", { name: "我已付款", exact: true });
    await expect(paidButton).toBeVisible();
    const readsBeforeCheck = orderReads;
    await paidButton.click();
    await expect.poll(() => orderReads).toBeGreaterThan(readsBeforeCheck);
    await expect(paidButton).toBeEnabled();
    expect(creations).toBe(1);
    await expect(dialog.getByText("已到账", { exact: true })).toHaveCount(0);
    const reopen = dialog.getByRole(mode === "desktop" ? "button" : "link", {
      name: "重新打开付款页",
    });
    if (mode === "desktop") {
      await reopen.click();
      await expect.poll(() => opened.length).toBe(2);
      expect(opened[1]).toBe(orders[0]!.payment_url);
    } else {
      await expect(reopen).toHaveAttribute("href", orders[0]!.payment_url!);
    }
    await expect(dialog.getByText("等待付款", { exact: true })).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds!.width).toBeLessThanOrEqual(mode === "mobile" ? 390 : 1200);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const dir = fileURLToPath(new URL("../../../.tutti-dev/payment-review/", import.meta.url));
    mkdirSync(dir, { recursive: true });
    await page.mouse.move(0, 0);
    await page.screenshot({ path: dir + mode + "-pending.png", fullPage: true });
    orders[0] = {
      ...orders[0]!,
      status: "crediting",
      payment_url: null,
      paid_at: new Date().toISOString(),
    };
    await paidButton.click();
    await expect(dialog.getByText("已付款，到账中", { exact: true })).toBeVisible();
    await expect(paidButton).toHaveCount(0);
    await expect(reopen).toHaveCount(0);
    await expect(dialog.getByText("已收到付款，无需再次支付。")).toBeVisible();
    const before = usageReads;
    credited = true;
    orders[0] = { ...orders[0], status: "credited", credited_at: new Date().toISOString() };
    await dialog.getByRole("button", { name: "刷新", exact: true }).click();
    await expect(dialog.getByText("已到账", { exact: true })).toBeVisible();
    await expect(dialog.locator(".account-credit-balance")).toContainText("2,119");
    expect(usageReads).toBeGreaterThan(before);
    expect(creations).toBe(1);
    await page.screenshot({ path: dir + mode + "-credited.png", fullPage: true });
    await page.reload();
    await expect(dialog).toBeVisible();
    expect(creations).toBe(1);
    if (mode === "desktop") {
      const ref = orders[0].order_ref;
      orders[0] = {
        ...orders[0],
        status: "pending",
        expires_at: new Date(Date.now() - 1000).toISOString(),
        payment_url: "https://openapi.alipay.com/gateway.do?expired=fixture",
      };
      await page.goto(origin + "/projects?panel=credits&order=" + ref);
      await expect(dialog.getByText("付款入口已过期", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "支付宝付款" })).toHaveCount(0);
      usageUnavailable = true;
      orders[0] = { ...orders[0], status: "crediting", payment_url: null };
      await page.reload();
      await expect(dialog.getByText("已付款，到账中", { exact: true })).toBeVisible();
      usageUnavailable = false;
      orders[0] = {
        ...orders[0],
        status: "pending",
        expires_at: new Date(Date.now() + 1200_000).toISOString(),
        payment_url: "https://openapi.alipay.com/gateway.do?fixture=" + "x".repeat(9000),
      };
      await page.reload();
      await expect(dialog.getByRole("link", { name: "支付宝付款" })).toHaveAttribute(
        "href",
        orders[0].payment_url!,
      );
      const popup = page.waitForEvent("popup");
      await dialog.getByRole("link", { name: "支付宝付款" }).click();
      await (await popup).close();
      await expect(paidButton).toBeVisible();
      await expect(dialog.getByRole("link", { name: "重新打开付款页" })).toBeVisible();
      expect(creations).toBe(1);
    }
  });
}
