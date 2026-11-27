import type { ProjectAccessChange } from "@tutti/shared/schemas/api";
import { expect, test } from "@playwright/test";
import {
  createRelayProjectRef,
  createRelayAccountRef,
  relayProjectRouteSegment,
} from "@tutti/shared/ids";

test("Offline project settings manage membership without a Host and keep removed members collapsed", async ({
  page,
}) => {
  const project = createRelayProjectRef(),
    owner = createRelayAccountRef(),
    member = createRelayAccountRef();
  let state = "active",
    version = 0;
  const self = {
    account_ref: owner,
    display_name: "Owner",
    role: "owner",
    state: "active",
    version: 0,
  };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    const reply = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path.includes("/host/api/v1/"))
      return reply(
        { error: { code: "host_unavailable", message: "offline", retryable: true } },
        503,
      );
    if (path.endsWith("/access")) {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON() as {
          command_id: string;
          payload: ProjectAccessChange;
        };
        expect(body.payload.expected_version).toBe(version);
        state = body.payload.action === "remove" ? "removed" : "left";
        version++;
        return reply({
          command_id: body.command_id,
          disposition: { kind: "updated", state, version },
        });
      }
      const row = { account_ref: member, display_name: "Morgan", role: "member", state, version };
      return reply({
        relay_project_ref: project,
        display_name: "Shared notes",
        surface: "standalone",
        self,
        members: [self, ...(state === "active" ? [row] : [])],
        removed_members: state === "removed" ? [row] : [],
      });
    }
    if (path.endsWith("/me"))
      return reply({
        account: {
          account_ref: owner,
          email: "owner@example.test",
          display_name: "Owner",
          profile_complete: true,
          avatar: { kind: "initials", initials: "O", color: "green" },
        },
      });
    if (path.endsWith("/managed-access"))
      return reply({ delegations: [], sessions: [], truncated: false });
    if (path.endsWith("/managed-usage"))
      return reply({ state: "not_initialized", unit: "newapi_quota" });
    if (path.endsWith("/events"))
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": connected\n\n",
      });
    return reply({ projects: [] });
  });
  await page.goto(`/projects/${relayProjectRouteSegment(project)}/settings`);
  const section = page.getByRole("region", { name: "Members & collaboration", exact: true });
  await expect(section.getByText("Morgan", { exact: true })).toBeVisible();
  await section.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(
    section.getByText("Their access will end. They cannot rejoin until you allow it."),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await section.getByRole("button", { name: "Remove member", exact: true }).click();
  await expect(section.getByText("Removed members", { exact: true })).toBeVisible();
  await expect(section.getByText("Morgan", { exact: true })).toBeHidden();
  await section.getByText("Removed members", { exact: true }).click();
  await section.getByRole("button", { name: "Allow rejoining", exact: true }).click();
  await section
    .getByRole("region", { name: "Allow rejoining" })
    .getByRole("button", { name: "Allow rejoining", exact: true })
    .click();
  await expect(section.getByText("Morgan", { exact: true })).toHaveCount(0);
  expect(state).toBe("left");
});
