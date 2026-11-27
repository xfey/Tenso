import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { createPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";

test.beforeAll(() => {
  execFileSync("npm", ["run", "build"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, VITE_TUTTI_RELAY_URL: "" },
    timeout: 120_000,
  });
});

test("Browser never connects to an available local Console", async ({ page }) => {
  test.setTimeout(90_000);
  const origin = "https://studio.tutti.test";
  const cwd = mkdtempSync(join(tmpdir(), "tutti-studio-browser-"));
  const refs = [0, 1, 2].map(() => createPrefixedId(ID_PREFIXES.relayProject));
  const account = {
    account_ref: createPrefixedId(ID_PREFIXES.relayAccount),
    email: "alex@example.test",
    display_name: "Alex Chen",
    profile_complete: true,
    avatar: { kind: "initials", initials: "AC", color: "green" },
  };
  const localProjects = [
    {
      project_id: "prj_DESIGN",
      display_name: "Design team",
      workspace_path: "/Users/demo/Projects/design-team",
      surface_profile: { version: 1, kind: "feishu" },
      status: "online",
      provider_status: "managed",
      relay_project_ref: refs[0],
      relay_origin: origin,
    },
    {
      project_id: "prj_NOTES",
      display_name: "Field notes",
      workspace_path: "/Users/demo/Projects/field-notes",
      surface_profile: { version: 1, kind: "standalone" },
      status: "stopped",
      provider_status: "configured",
      relay_project_ref: refs[2],
      relay_origin: origin,
    },
    {
      project_id: "prj_SKETCH",
      display_name: "Sketchbook",
      workspace_path: "/Users/demo/Projects/sketchbook",
      surface_profile: { version: 1, kind: "feishu" },
      status: "stopped",
      provider_status: "configured",
    },
  ];
  const native = fork(
    fileURLToPath(new URL("./project-studio-native-fixture.mjs", import.meta.url)),
    [],
    {
      execArgv: ["--import", "tsx", "--conditions=development"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const methods: string[] = [];
  native.on("message", (message: { method?: string }) => {
    if (message.method) methods.push(message.method);
  });
  const started = new Promise<string>((resolve, reject) => {
    native.on("message", (message: { origin?: string }) => {
      if (message.origin) resolve(message.origin);
    });
    native.once("error", reject);
    native.once("exit", () => reject(new Error("Native fixture exited")));
  });
  native.send({ cwd, projects: localProjects, desktop: { origin } });
  await started;
  let closed = false;
  try {
    let signedIn = true;
    let manyProjects = false;
    const extraProjects = Array.from({ length: 40 }, (_, index) => ({
      relay_project_ref: createPrefixedId(ID_PREFIXES.relayProject),
      display_name: `Research project ${index + 1}`,
      surface: "standalone",
      role: "member",
      host_status: "online",
    }));
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Only HTTPS Web assets and Relay metadata are fixtures. HTTP loopback is NOT intercepted.
    await page.route(`${origin}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const send = (data: unknown, status = 200) =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/api/v1/me")
        return signedIn ? send({ account }) : send({ error: { code: "unauthorized" } }, 401);
      if (path === "/api/v1/account/projects")
        return send({
          projects: [
            {
              relay_project_ref: refs[0],
              display_name: "Design team",
              surface: "feishu",
              role: "owner",
              host_status: "online",
            },
            {
              relay_project_ref: refs[1],
              display_name: "Website MVP",
              surface: "standalone",
              role: "member",
              host_status: "online",
            },
            {
              relay_project_ref: refs[2],
              display_name: "Field notes",
              surface: "standalone",
              role: "owner",
              host_status: "offline",
            },
            ...(manyProjects ? extraProjects : []),
          ],
          truncated: false,
        });
      if (path === "/api/v1/account/managed-usage")
        return send({
          state: "ready",
          remaining: 120000,
          used: 400,
          request_count: 2,
          unit: "newapi_quota",
        });
      if (path === "/api/v1/account/managed-access")
        return send({ delegations: [], sessions: [], truncated: false });
      if (path === "/api/v1/local-console/account-handoffs") return send({ status: "registered" });
      if (path === "/api/v1/auth/logout") {
        signedIn = false;
        return send({ status: "signed_out" });
      }
      if (path.startsWith("/api/")) return send({}, 404);
      const asset = /^\/assets\/[A-Za-z0-9_.-]+$/u.test(path) ? path.slice(1) : "index.html";
      return route.fulfill({ path: fileURLToPath(new URL(`../dist/${asset}`, import.meta.url)) });
    });
    await page.addInitScript(() => {
      document.addEventListener(
        "click",
        (event) => {
          if ((event.target as Element).closest('a[href^="tenso://"]')) event.preventDefault();
        },
        { capture: true },
      );
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${origin}/projects`);
    await page.context().grantPermissions(["local-network-access"], { origin });
    const nav = page.locator(".desktop-project-navigation");
    await expect(nav.getByRole("button", { name: "Design team", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Field notes", exact: true })).toBeHidden();
    await nav.locator(".desktop-sidebar-stopped summary").click();
    await expect(nav.getByRole("button", { name: "Field notes", exact: true })).toBeVisible();
    expect(methods).toEqual([]);
    manyProjects = true;
    await page.reload();
    await expect(
      nav.getByRole("button", { name: "Research project 40", exact: true }),
    ).toBeAttached();
    await nav
      .getByRole("button", { name: "Research project 40", exact: true })
      .scrollIntoViewIfNeeded();
    expect(await nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    manyProjects = false;
    await page.reload();
    let opens = 0;
    await page.route(`${origin}/api/v1/projects/${refs[1]}/open`, (route) => {
      opens++;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "host_unavailable", message: "Fixture" } }),
      });
    });
    await nav.getByRole("button", { name: "Website MVP", exact: true }).click();
    await expect.poll(() => opens).toBe(1);
    await page.getByRole("button", { name: "Create in App", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create in App", exact: true });
    await expect(dialog.getByRole("link", { name: "Open Tenso", exact: true })).toHaveAttribute(
      "href",
      /action=create/,
    );
    await expect(dialog.getByRole("link", { name: "Linux / CLI" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page
      .locator(".desktop-sidebar-footer")
      .getByRole("button", { name: "Alex Chen", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Connect this computer", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
    await expect(page.getByText("/Users/demo/Projects/field-notes", { exact: true })).toHaveCount(
      0,
    );
    expect(methods).toEqual([]);
    native.kill("SIGTERM");
    await once(native, "exit");
    closed = true;
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.locator(".desktop-sidebar")).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(methods.some((method) => method.includes("/stop") || method.includes("/launch"))).toBe(
      false,
    );
  } finally {
    if (!closed) {
      native.kill("SIGTERM");
      await once(native, "exit");
    }
    rmSync(cwd, { recursive: true, force: true });
  }
});
