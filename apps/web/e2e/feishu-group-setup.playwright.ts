import { expect, test } from "@playwright/test";
const token = "a".repeat(43);
test("verifies identity then explicitly creates; a lost response resumes the same setup", async ({
  page,
}) => {
  let status = "authorization_required",
    display: string | undefined,
    attempts = 0;
  const bodies: unknown[] = [];
  await page.addInitScript(() => {
    (window as unknown as { tt: unknown }).tt = {
      requestAccess: (input: { success: (result: unknown) => void; state: string }) =>
        input.success({ code: "synthetic_auth", state: input.state }),
    };
  });
  await page.route("**/api/v1/platform-sessions/feishu/group-setup/*", async (route) => {
    const action = new URL(route.request().url()).pathname.split("/").at(-1),
      body = route.request().postDataJSON() as { token: string };
    expect(body.token).toBe(token);
    if (action === "bootstrap") {
      await route.fulfill({
        json: {
          app_id: "cli_fixture",
          state: "b".repeat(43),
          expires_at: "2099-01-01T00:00:00.000Z",
        },
      });
      return;
    }
    if (action === "authorize") {
      display = "Shawn";
      status = "ready";
    }
    if (action === "confirm") {
      attempts++;
      bodies.push(body);
      status = attempts === 1 ? "failed" : "connected";
      if (attempts === 1) {
        await route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Interrupted", retryable: true } },
        });
        return;
      }
    }
    await route.fulfill({
      json: {
        status,
        project_name: "Photography",
        ...(display ? { display_name: display } : {}),
        ...(status === "connected"
          ? { group_url: "https://applink.feishu.cn/client/chat/open?openChatId=oc_fixture" }
          : {}),
      },
    });
  });
  await page.goto(`/feishu?setup=group#setup_token=${token}`);
  await expect(page.getByRole("button", { name: "Confirm Feishu account" })).toBeEnabled();
  await page.getByRole("button", { name: "Confirm Feishu account" }).click();
  await expect(page.getByText("Create the group as Shawn.")).toBeVisible();
  expect(attempts).toBe(0);
  await page.screenshot({ animations: "disabled", path: "/tmp/tenso-feishu-confirm-review.png" });
  await page.getByRole("button", { name: "Create and connect" }).click();
  await expect(
    page.getByText("Could not finish connecting. Try again to continue the same setup."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create and connect" }).click();
  await expect(page.getByRole("link", { name: "Open in Feishu" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open in Feishu" })).toHaveAttribute(
    "href",
    "https://applink.feishu.cn/client/chat/open?openChatId=oc_fixture",
  );
  expect(bodies[0]).toEqual(bodies[1]);
});
test("does not offer existing-group commands; missing launch capability fails without mutation", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/group-setup/**", async (route) => {
    calls++;
    await route.abort();
  });
  await page.goto("/feishu?setup=group");
  await expect(
    page.getByText("This connection has expired. Continue from the Tenso app."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm Feishu account" })).toBeDisabled();
  expect(calls).toBe(0);
  await expect(page.getByText(/connect <|Copy connection command/)).toHaveCount(0);
});
