import { expect, test, type Page, type Route } from "@playwright/test";

const continuationAccessToken = "c".repeat(43);
const now = "2026-08-17T00:00:00.000Z";

function account() {
  return {
    account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
    email: "ada@example.test",
    display_name: "Ada",
    profile_complete: true,
    avatar: { kind: "initials", initials: "AD", color: "green" },
  } as const;
}

function accountSession() {
  return {
    account_session_ref: "relay_account_session_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
    account_ref: account().account_ref,
    created_at: now,
    transport: "http_only_cookie",
  } as const;
}

function json(body: unknown, headers: Record<string, string> = {}) {
  return {
    contentType: "application/json",
    headers,
    body: JSON.stringify(body),
  };
}

function relayHeaders(route: Route): Record<string, string> {
  const origin = route.request().headers().origin;
  return origin === undefined
    ? {}
    : {
        "access-control-allow-credentials": "true",
        "access-control-allow-origin": origin,
      };
}

async function installAccountGateApi(
  page: Page,
  options: { signedIn?: boolean } = {},
): Promise<void> {
  let accountReady = false;
  let accountDisplayName: string | undefined;
  let relaySignedIn = options.signedIn === true;
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          ...relayHeaders(route),
          "access-control-allow-headers": "content-type,x-requested-with",
          "access-control-allow-methods": "GET,POST,OPTIONS",
        },
      });
      return;
    }

    if (url.pathname === "/local-console/v1/bootstrap") {
      await route.fulfill(
        json({
          account_gate: accountReady
            ? {
                status: "ready",
                ...(accountDisplayName === undefined
                  ? {}
                  : { account: { display_name: accountDisplayName } }),
              }
            : { status: "required" },
          csrf_token: "local-console-csrf",
          version: "0.1.85",
          invocation: {
            source: "terminal",
            current_directory: "/workspace/account-gated-project",
          },
          platform: "darwin",
          folder_picker: "macos",
        }),
      );
      return;
    }

    if (url.pathname === "/local-console/v1/account-continuations") {
      await route.fulfill(
        json({
          access_token: continuationAccessToken,
          expires_at: "2026-08-17T00:15:00.000Z",
        }),
      );
      return;
    }

    if (url.pathname === "/local-console/v1/session") {
      accountReady = true;
      const body = request.postDataJSON() as { account_display_name?: string };
      accountDisplayName = body.account_display_name;
      await route.fulfill(
        json({
          csrf_token: "local-console-csrf",
          context_token: "continued-invocation-context",
          expires_at: "2026-08-17T12:00:00.000Z",
        }),
      );
      return;
    }

    if (url.pathname === "/local-console/v1/projects") {
      await route.fulfill(json({ projects: [] }));
      return;
    }

    if (url.pathname === "/local-console/v1/package-update") {
      await route.fulfill(
        json({
          current_version: "0.1.85",
          status: "up_to_date",
          can_update: false,
        }),
      );
      return;
    }

    if (url.pathname === "/api/v1/me") {
      if (relaySignedIn) {
        await route.fulfill(
          json(
            {
              account: account(),
              account_session: accountSession(),
            },
            relayHeaders(route),
          ),
        );
        return;
      }
      await route.fulfill({
        status: 401,
        ...json(
          {
            error: {
              code: "unauthorized",
              message: "Unauthorized",
              retryable: false,
            },
          },
          relayHeaders(route),
        ),
      });
      return;
    }

    if (url.pathname === "/api/v1/local-console/account-handoffs") {
      const body = request.postDataJSON() as { handoff_token?: string };
      if (!relaySignedIn || body.handoff_token !== continuationAccessToken) {
        await route.fulfill({ status: 401, ...json({ error: { code: "unauthorized" } }) });
        return;
      }
      await route.fulfill(
        json(
          {
            expires_at: "2026-08-17T00:10:00.000Z",
            visibility: "hash_only",
          },
          relayHeaders(route),
        ),
      );
      return;
    }

    if (url.pathname === "/api/v1/auth/email/start") {
      await route.fulfill(
        json(
          {
            command_id: "idem_account_gate_email_start",
            disposition: { kind: "otp_sent" },
            result: {
              challenge: {
                challenge_ref: "relay_auth_challenge_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
                email_hint: "a***@example.test",
                expires_at: now,
                resend_after: now,
              },
            },
          },
          relayHeaders(route),
        ),
      );
      return;
    }

    if (url.pathname === "/api/v1/auth/email/verify") {
      relaySignedIn = true;
      await route.fulfill({
        ...json(
          {
            command_id: "idem_account_gate_email_verify",
            disposition: { kind: "logged_in" },
            result: {
              account: account(),
              account_session: accountSession(),
            },
          },
          relayHeaders(route),
        ),
        headers: {
          ...relayHeaders(route),
          "set-cookie": "tutti_session=account-gate-session; Path=/; HttpOnly; SameSite=Lax",
        },
      });
      return;
    }

    if (url.pathname === "/api/v1/auth/logout") {
      relaySignedIn = false;
      await route.fulfill(
        json(
          {
            command_id: "idem_account_gate_logout",
            disposition: { kind: "logged_out" },
          },
          relayHeaders(route),
        ),
      );
      return;
    }

    if (url.pathname.startsWith("/local-console/v1/")) {
      await route.fulfill({ status: 404, body: "Unhandled Local Console mock route" });
      return;
    }

    await route.continue();
  });
}

test("signs in before showing Local Console and returns to the same invocation", async ({
  page,
}) => {
  await installAccountGateApi(page);
  await page.goto("/console");

  await expect(page).toHaveURL(/\/account\/local-console#/u);
  await expect(page).toHaveTitle("Tenso");
  const accountGate = page.locator(".homepage-entry-desktop");
  await accountGate.getByLabel("Email").fill("ada@example.test");
  await accountGate.getByRole("button", { name: "Send code" }).click();
  await accountGate.getByLabel("Email verification code").fill("123456");
  await accountGate.getByRole("button", { name: "Verify email code" }).click();

  await expect(page).toHaveURL(/\/console$/u);
  await expect(page).toHaveTitle("Projects | Tenso");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.getByText("Ada", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const projectHeader = page.locator(".project-center-card-header");
  await expect(projectHeader.getByText("Ada", { exact: true })).toBeVisible();
  await expect(projectHeader.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(projectHeader.getByRole("button", { name: "Refresh projects" })).toHaveCount(0);
  const scopeActions = page.locator(".project-scope-toolbar-action");
  await expect(scopeActions.getByRole("button", { name: "Refresh projects" })).toBeVisible();
  await expect(scopeActions.getByRole("button", { name: "New project" })).toBeVisible();
  await expect
    .poll(() =>
      page.locator(".product-page-decor").evaluate((element) => getComputedStyle(element).opacity),
    )
    .toBe("0.42");
  await expect(page.getByText("No available projects on this computer.")).toBeVisible();
});

test("returns an existing Relay session without showing the login form", async ({ page }) => {
  await installAccountGateApi(page, { signedIn: true });
  await page.goto("/console");

  await expect(page).toHaveURL(/\/console$/u);
  await expect(page).toHaveTitle("Projects | Tenso");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.getByText("Ada", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveCount(0);
});

test("signs out from Local Console and stays in the account gate", async ({ page }) => {
  await installAccountGateApi(page, { signedIn: true });
  await page.goto("/console");

  await expect(page).toHaveURL(/\/console$/u);
  await page.getByRole("button", { name: "Sign out" }).click();

  await expect(page).toHaveURL(/\/account\/local-console#/u);
  await expect(page.locator(".homepage-entry-desktop").getByLabel("Email")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Projects" })).toHaveCount(0);
});
