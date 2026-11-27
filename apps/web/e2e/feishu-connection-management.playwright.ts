import { expect, test } from "@playwright/test";
import {
  createRelayProjectRef,
  createRelayAccountRef,
  relayProjectRouteSegment,
} from "@tutti/shared/ids";
import type { FeishuConnection } from "@tutti/shared/schemas/api";

test("Feishu owner can read connection status offline without mutation controls or Host access", async ({
  page,
}) => {
  const project = createRelayProjectRef(),
    account = createRelayAccountRef();
  let hostReads = 0;
  const connection: FeishuConnection = {
    state: "active",
    version: 1,
    reason: null,
  };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (path.includes("/host/") || path.includes("/platform-sessions/")) {
      hostReads++;
      return reply({}, 503);
    }
    if (path.endsWith("/me"))
      return reply({
        account: {
          account_ref: account,
          email: "owner@example.test",
          display_name: "Owner",
          profile_complete: true,
          avatar: { kind: "initials", initials: "O", color: "green" },
        },
      });
    if (path.endsWith("/account/projects"))
      return reply({
        projects: [
          {
            relay_project_ref: project,
            display_name: "Shared poems",
            host_status: "offline",
            surface: "feishu",
            role: "owner",
          },
        ],
        truncated: false,
      });
    if (path.endsWith("/connection")) {
      expect(route.request().method()).toBe("GET");
      return reply(connection);
    }
    if (path.endsWith("/events"))
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": connected\n\n",
      });
    return reply({
      state: "not_initialized",
      projects: [],
      sessions: [],
      installations: [],
      delegations: [],
    });
  });
  await page.goto(`/projects/${relayProjectRouteSegment(project)}/settings`);
  const section = page.getByRole("region", { name: "Feishu connection", exact: true });
  await expect(
    page
      .getByRole("region", { name: "Project settings", exact: true })
      .getByText("Shared poems", { exact: true }),
  ).toBeVisible();
  await expect(section.getByText("Connected", { exact: true })).toBeVisible();
  await expect(
    section.getByRole("button", { name: /Disconnect|Reconnect|Continue tasks/ }),
  ).toHaveCount(0);
  connection.state = "disabled";
  connection.reason = "bot_removed";
  connection.version++;
  await page.reload();
  await expect(section.getByText("Disconnected", { exact: true })).toBeVisible();
  await expect(section.getByText("New work is paused. Files and history are kept.")).toBeVisible();
  await expect(section.getByRole("button")).toHaveCount(0);
  expect(hostReads).toBe(0);
});
