import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  createPrefixedId,
  createProjectId,
  createRelayProjectRef,
  createPaymentOrderRef,
  ID_PREFIXES,
} from "@tutti/shared/ids";
import type { ManagedProjectPreparation, ManagedProjectDraftInput } from "@tutti/api-client";
import type { PaymentOrder } from "@tutti/shared/schemas/api";

async function installManagedApi(
  context: BrowserContext,
  origin: string,
  options: {
    stale?: boolean;
    lost?: boolean;
    mismatch?: boolean;
    existing?: boolean;
    validationUnknown?: boolean;
    authorizeGate?: Promise<void>;
    reconcileGate?: Promise<void>;
    creditUnavailable?: boolean;
    fundingFailure?: "managed_balance_exhausted" | "managed_trial_not_enabled";
  } = {},
) {
  const existing = {
    project_id: createProjectId(),
    relay_project_ref: createRelayProjectRef(),
    display_name: "Existing project",
    workspace_path: "/workspace/existing",
    surface_profile: { kind: "feishu", version: 1 },
    status: "stopped",
    provider_status: "configured",
  };
  let prepared: ManagedProjectPreparation | null = null;
  let authorized = false,
    launched = false;
  let funded = false;
  let payment: PaymentOrder | null = null;
  const folderInputs: Record<string, string>[] = [];
  const preparations: ManagedProjectDraftInput[] = [];
  const counts = { prepare: 0, authorize: 0, readback: 0, reconcile: 0, validate: 0, launch: 0 };
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    const headers = request.headers().origin
      ? {
          "access-control-allow-origin": request.headers().origin!,
          "access-control-allow-credentials": "true",
        }
      : {};
    const send = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        headers,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    if (url.pathname.endsWith("/feishu-group-setup"))
      return send({ status: "authorization_required", project_name: "trial" });
    if (options.fundingFailure && url.pathname === "/api/v1/account/payments") {
      if (request.method() === "POST") {
        expect(payment).toBeNull();
        payment = {
          order_ref: createPaymentOrderRef(),
          amount_fen: 10,
          microcredits: 10_000_000,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 1200_000).toISOString(),
          status: "pending",
          paid_at: null,
          credited_at: null,
          payment_url: "https://openapi.alipay.com/gateway.do?fixture=recovery",
        };
        return send(payment);
      }
      return send({
        enabled: true,
        offers: [{ amount_fen: 10, microcredits: 10_000_000 }],
        orders: payment ? [payment] : [],
        has_more: false,
        server_time: new Date().toISOString(),
      });
    }
    if (options.fundingFailure && url.pathname.startsWith("/api/v1/account/payments/"))
      return send(payment);
    if (
      options.fundingFailure &&
      ["/api/v1/account/managed-usage", "/local-console/v1/account/managed-usage"].includes(
        url.pathname,
      )
    )
      return send(
        !funded && options.fundingFailure === "managed_trial_not_enabled"
          ? { state: "not_initialized", unit: "newapi_quota" }
          : {
              state: "ready",
              remaining: funded ? 10_000_000 : 0,
              used: 0,
              request_count: 0,
              unit: "newapi_quota",
              credits: {
                pricing_version: "tenso-credit-20261013",
                funding: funded ? "purchase" : "none",
                remaining_microcredits: funded ? 10_000_000 : 0,
                used_microcredits: 0,
                recent: [],
                has_more: false,
              },
            },
      );
    if (request.method() === "OPTIONS")
      return route.fulfill({
        status: 204,
        headers: {
          ...headers,
          "access-control-allow-headers": "content-type,x-requested-with",
          "access-control-allow-methods": "GET,POST,OPTIONS",
        },
      });
    if (url.pathname === "/local-console/v1/bootstrap")
      return send({
        csrf_token: "test-csrf",
        default_projects_directory: "/workspace/Tenso",
        version: "0.1.119",
        account_gate: { status: "ready", account: { display_name: "Ada" } },
        invocation: { source: "terminal", current_directory: "/workspace/trial" },
        platform: "darwin",
        folder_picker: "macos",
      });
    if (url.pathname === "/local-console/v1/folders/pick")
      return send({ kind: "selected", path: "/workspace/chosen" });
    if (url.pathname === "/local-console/v1/folders/create") {
      const input = request.postDataJSON() as Record<string, string>;
      folderInputs.push(input);
      return send({
        workspace_path: `${input.parent_directory ?? "/workspace/Tenso"}/${input.display_name}`,
      });
    }
    if (url.pathname === "/local-console/v1/package-update")
      return send({ current_version: "0.1.119", status: "up_to_date", can_update: false });
    if (url.pathname === "/local-console/v1/heartbeat") return send({ status: "ok" });
    if (url.pathname === "/local-console/v1/account/managed-usage")
      return options.creditUnavailable
        ? send({ error: { code: "managed_usage_unavailable", request_id: "treq_credit" } }, 503)
        : send({
            state: "ready",
            remaining: 120000,
            used: 400,
            request_count: 2,
            unit: "newapi_quota",
          });
    if (url.pathname === "/api/v1/me")
      return send({
        account: {
          account_ref: "relay_account_01K6NW6J2J9VEJ2FDE9YFSJZ9A",
          email: "ada@example.test",
          display_name: "Ada",
          profile_complete: true,
          avatar: { kind: "initials", initials: "AD", color: "green" },
        },
      });
    if (url.pathname === "/local-console/v1/managed-projects/prepare") {
      counts.prepare++;
      const body = request.postDataJSON() as ManagedProjectDraftInput;
      expect(body).not.toHaveProperty("api_key");
      preparations.push(body);
      const projectId = body.existing_project_id ?? createProjectId(),
        expiry = new Date(Date.now() + 600_000).toISOString();
      prepared = {
        relay_origin: origin,
        draft: {
          ...body,
          project_id: projectId,
          state: "awaiting_authorization",
          expires_at: expiry,
        },
        preparation: {
          request_ref: body.request_ref,
          project_id: projectId,
          surface: body.surface,

          installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
          installation_secret_hash: `sha256:${"a".repeat(64)}`,
          handoff_token_hash: `sha256:${"b".repeat(64)}`,
          host_registration_secret_hash: `sha256:${"c".repeat(64)}`,
          trial_consent: "trial-project-v1",
          expires_before: expiry,
          ...(body.existing_project_id === undefined
            ? {}
            : { existing_relay_project_ref: existing.relay_project_ref }),
        },
      };
      return send(prepared);
    }
    const creation = () => ({
      creation_ref: createPrefixedId(ID_PREFIXES.managedCreation),
      project_id: prepared!.draft.project_id,
      installation_ref: prepared!.preparation.installation_ref,
      surface: prepared!.draft.surface,

      expires_at: prepared!.draft.expires_at,
      state: "prepared",
    });
    if (url.pathname === "/local-console/v1/managed-projects/authorize") {
      counts.authorize++;
      expect(request.postDataJSON()).toEqual({
        request_ref: prepared!.draft.request_ref,
        trial_consent: "trial-project-v1",
      });
      await options.authorizeGate;
      if (options.fundingFailure && !funded)
        return send({ error: { code: options.fundingFailure, request_id: "treq_funding" } }, 402);
      if (options.stale)
        return send(
          {
            error: {
              code: "console_setup_access_invalid",
              request_id: "treq_stale",
              retryable: false,
            },
          },
          403,
        );
      authorized = true;
      if (options.lost && counts.authorize === 1) return route.abort("failed");
      prepared!.draft.state = "prepared";
      return send(prepared);
    }
    if (url.pathname === "/api/v1/managed-projects/preparation-status") {
      counts.readback++;
      return send({
        ...creation(),
        ...(options.mismatch ? { project_id: createProjectId() } : {}),
      });
    }
    if (url.pathname === "/local-console/v1/managed-projects/read") return send(prepared);
    if (url.pathname === "/local-console/v1/managed-projects/reconcile") {
      counts.reconcile++;
      await options.reconcileGate;
      if (!authorized)
        return send(
          { error: { code: "authority_target_not_found", request_id: "treq_wait" } },
          404,
        );
      if (prepared!.draft.state === "awaiting_authorization") prepared!.draft.state = "prepared";
      return send(
        options.mismatch
          ? { ...prepared, draft: { ...prepared!.draft, project_id: createProjectId() } }
          : prepared,
      );
    }
    if (url.pathname === "/local-console/v1/managed-projects/validate") {
      counts.validate++;
      if (!authorized)
        return send(
          {
            error: {
              code: "authority_target_not_found",
              request_id: "treq_wait",
              retryable: false,
            },
          },
          404,
        );
      prepared!.draft.state = options.validationUnknown ? "validation_unknown" : "validated";
      return send(prepared);
    }
    const project = () => ({
      project_id: prepared!.draft.project_id,
      display_name: "trial",
      workspace_path: "/workspace/trial",
      surface_profile: { kind: "feishu", version: 1 },
      relay_project_ref: existing.relay_project_ref,
      status: "online",
      provider_status: "managed",
      provider_model: "Tenso",
    });
    if (url.pathname === "/local-console/v1/managed-projects/launch") {
      counts.launch++;
      expect(prepared!.draft.state).toBe("validated");
      launched = true;
      prepared!.draft.state = "registered";
      if (prepared!.draft.surface === "standalone")
        return send({
          project: project(),
          project_created: true,
          join_url: `${origin}/join/managed-fixture`,
        });
      return send({
        project: project(),
        project_created: true,
        feishu_setup: {
          state: "pairing_required",
          visibility: "visible_once",
          command: "/tenso connect ABCDEFGHJKLMNPQRSTUV",
          pairing_code: "ABCDEFGHJKLMNPQRSTUV",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      });
    }
    if (url.pathname === "/local-console/v1/projects")
      return send({ projects: launched ? [project()] : options.existing ? [existing] : [] });
    if (url.pathname.startsWith("/local-console/v1/")) return send({}, 404);
    return route.continue();
  });
  return {
    counts,
    existing,
    folderInputs,
    preparations,
    confirmPayment: () => {
      expect(payment).not.toBeNull();
      funded = true;
      payment = {
        ...payment!,
        status: "credited",
        payment_url: null,
        paid_at: new Date().toISOString(),
        credited_at: new Date().toISOString(),
      };
    },
  };
}

async function goToProvider(page: Page, surface = "standalone") {
  await page.goto("/console");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name", { exact: true }).fill("trial");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  if (surface === "feishu") await page.getByRole("radio", { name: /Feishu/u }).check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}
async function goToFeishuProvider(page: Page) {
  await goToProvider(page, "feishu");
}
async function expectFeishuConnection(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Connect Feishu", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Connect Feishu", exact: true })).toBeEnabled();
  await expect(dialog).not.toContainText("/tenso connect");
}

async function expectMatchingChoiceIcons(page: Page) {
  const icons = page.locator(".product-choice-icon > .brand-icon, .product-choice-icon > svg");
  await expect(icons).toHaveCount(2);
  for (const icon of await icons.all()) {
    expect(await icon.boundingBox()).toMatchObject({ width: 32, height: 32 });
  }
  const brand = page.locator(".product-choice-icon .brand-icon");
  await expect(brand).toHaveCSS("filter", "none");
  await expect(brand).toHaveCSS("transform", "none");
  await expect(brand).toHaveCSS("mask-size", "contain");
  await expect(brand).not.toHaveCSS("mask-image", "none");
}

test("starts with a name, allocates on Launch only and keeps Feishu project metadata", async ({
  page,
  context,
  baseURL,
}) => {
  const { counts, folderInputs, preparations } = await installManagedApi(context, baseURL!);
  await page.goto("/console");
  await page.getByRole("button", { name: "New project" }).click();
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Save projects in")).toBeHidden();
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  await page.getByLabel("Project name", { exact: true }).fill("Poetry project");
  await page.getByText("Add a description (optional)", { exact: true }).click();
  await page.getByLabel("Project description", { exact: true }).fill("Take turns writing poems");
  await page.screenshot({
    path: test.info().outputPath("project-desktop.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("radio", { name: /Tenso Workspace/u })).toBeChecked();
  await expectMatchingChoiceIcons(page);
  await page.getByRole("radio", { name: /Feishu/u }).check();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue("Poetry project");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  expect(folderInputs).toHaveLength(0);
  await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
  await expectFeishuConnection(page);
  expect(counts.launch).toBe(1);
  expect(folderInputs).toHaveLength(1);
  expect(folderInputs[0]).toMatchObject({ display_name: "Poetry project" });
  expect(folderInputs[0]).not.toHaveProperty("parent_directory");
  expect(preparations[0]).toMatchObject({
    workspace_path: "/workspace/Tenso/Poetry project",
    display_name: "Poetry project",
    description: "Take turns writing poems",
  });
});

for (const existing of [false, true])
  test(`optional location supports ${existing ? "existing project import" : "a chosen parent"}`, async ({
    page,
    context,
    baseURL,
  }) => {
    const { folderInputs, preparations } = await installManagedApi(context, baseURL!);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/console");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name", { exact: true }).fill("My project");
    if (existing) {
      await page
        .getByRole("button", { name: "Use an existing project folder", exact: true })
        .click();
      await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    } else {
      await page.getByText("Change location", { exact: true }).click();
      await page.getByRole("button", { name: "Choose location", exact: true }).click();
    }
    await expect(
      page.getByLabel(existing ? "Existing project folder" : "Save projects in", { exact: true }),
    ).toHaveValue("/workspace/chosen");
    await page.screenshot({
      path: test.info().outputPath(`project-${existing ? "import" : "location"}-narrow.png`),
      animations: "disabled",
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("radio", { name: /Feishu/u }).check();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
    await expectFeishuConnection(page);
    expect(folderInputs).toHaveLength(existing ? 0 : 1);
    if (!existing) expect(folderInputs[0]).toMatchObject({ parent_directory: "/workspace/chosen" });
    expect(preparations[0]).toMatchObject({
      display_name: "My project",
      workspace_path: existing ? "/workspace/chosen" : "/workspace/chosen/My project",
    });
  });

test("credit failures stay informational and never block custom model setup", async ({
  page,
  context,
  baseURL,
}) => {
  await installManagedApi(context, baseURL!, { creditUnavailable: true });
  await goToFeishuProvider(page);
  await expect(
    page
      .getByRole("group", { name: "Model access" })
      .getByText("Credit unavailable · Check Account"),
  ).toBeVisible();
  await page.getByRole("radio", { name: /Custom endpoint/u }).check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("New project steps").locator("li")).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  const checkButton = await page
    .getByRole("button", { name: "Check models", exact: true })
    .boundingBox();
  const modelInput = await page.getByRole("combobox", { name: "Model", exact: true }).boundingBox();
  expect(checkButton!.height).toBe(36);
  expect(
    Math.abs(checkButton!.y + checkButton!.height - modelInput!.y - modelInput!.height),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: test.info().outputPath("model-desktop.png"),
    animations: "disabled",
  });
  await expect(page.getByRole("button", { name: "Launch and continue" })).toBeDisabled();
});

test("Name first, three shared steps, Model only for custom access", async ({
  page,
  context,
  baseURL,
}) => {
  await installManagedApi(context, baseURL!);
  await goToProvider(page);
  const managed = page.getByRole("radio", { name: /Tenso credit/u });
  const custom = page.getByRole("radio", { name: /Custom endpoint/u });
  await expect(managed).toBeChecked();
  await expect(
    page.getByRole("group", { name: "Model access" }).getByText("120,000 credit remaining"),
  ).toBeVisible();
  await expect(page.getByLabel("API key", { exact: true })).toHaveCount(0);
  const left = await managed.locator("..").boundingBox(),
    right = await custom.locator("..").boundingBox();
  expect(left).not.toBeNull();
  expect(right).not.toBeNull();
  expect(right!.x).toBeGreaterThan(left!.x + left!.width);
  expect(right!.y).toBe(left!.y);
  await expectMatchingChoiceIcons(page);
  await page.screenshot({ path: test.info().outputPath("provider-cards.png") });
  await managed.focus();
  await page.keyboard.press("ArrowRight");
  await expect(custom).toBeChecked();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("Configure your model", { exact: true })).toBeVisible();
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
  await expect(page.getByLabel("New project steps").locator('[aria-current="step"]')).toContainText(
    "4",
  );
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await managed.check();
  await expect(
    page.getByRole("button", { name: "Launch and continue", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByText(/Uses your Tenso credit for team and background AI work/),
  ).toBeVisible();
  await expect(page.getByLabel("New project steps").locator('[aria-current="step"]')).toContainText(
    "3",
  );
});

test.describe("Retina choice icons", () => {
  test.use({ deviceScaleFactor: 2 });
  test("keeps matching icon sizes without a shadow rendering pass", async ({
    page,
    context,
    baseURL,
  }) => {
    await installManagedApi(context, baseURL!);
    await goToProvider(page);
    await expectMatchingChoiceIcons(page);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: test.info().outputPath("provider-retina.png"),
      animations: "disabled",
    });
    await page.locator(".product-choice-cards").screenshot({
      path: test.info().outputPath("provider-icons-retina.png"),
      animations: "disabled",
    });
  });
});

test("Provider cards stay selectable without horizontal overflow in a narrow Console", async ({
  page,
  context,
  baseURL,
}) => {
  await installManagedApi(context, baseURL!);
  await page.setViewportSize({ width: 520, height: 760 });
  await goToProvider(page);
  const managed = page.getByRole("radio", { name: /Tenso credit/u });
  const custom = page.getByRole("radio", { name: /Custom endpoint/u });
  const first = await managed.locator("..").boundingBox(),
    second = await custom.locator("..").boundingBox();
  expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
  expect(second!.x + second!.width).toBeLessThanOrEqual(520);
  await expectMatchingChoiceIcons(page);
  const close = await page.getByRole("button", { name: "Close", exact: true }).boundingBox();
  expect(close).toMatchObject({ width: 36, height: 36 });
  await page.screenshot({
    path: test.info().outputPath("provider-narrow.png"),
    animations: "disabled",
  });
  await custom.check();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByLabel("New project steps").locator("li")).toHaveCount(4);
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
});

test("existing project credit opt-in keeps identity and surface without a separate authorization page", async ({
  page,
  context,
  baseURL,
}) => {
  const { counts } = await installManagedApi(context, baseURL!, { existing: true });
  await page.goto("/console");
  await page.getByRole("button", { name: "Use Tenso credit", exact: true }).click();
  await expect(page.getByRole("radio", { name: /Custom endpoint/u })).toBeDisabled();
  await expect(page.getByLabel("Project folder", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("Existing project");
  await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
  await expectFeishuConnection(page);
  expect(counts.authorize).toBe(1);
  expect(counts.launch).toBe(1);
  expect(context.pages()).toHaveLength(1);
});

test("final Launch confirms once, validates then launches Feishu with no popup, BYOK or Join", async ({
  page,
  context,
  baseURL,
}) => {
  let release!: () => void;
  const authorizeGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let releaseReadback!: () => void;
  const reconcileGate = new Promise<void>((resolve) => {
    releaseReadback = resolve;
  });
  const { counts } = await installManagedApi(context, baseURL!, { authorizeGate, reconcileGate });
  await goToFeishuProvider(page);
  expect(counts.prepare).toBe(0);
  expect(counts.authorize).toBe(0);
  await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
  await expect(page.getByRole("button", { name: "Checking access", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
  expect(counts.validate).toBe(0);
  await expect(page.getByRole("progressbar")).toBeVisible();
  await expect(page.getByText("Checking access…", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("starting-project.png") });
  release();
  await expect.poll(() => counts.reconcile).toBe(1);
  await expect(page.getByRole("button", { name: "Checking access", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
  releaseReadback();
  await expectFeishuConnection(page);
  expect(counts).toMatchObject({ prepare: 1, authorize: 1, reconcile: 1, validate: 1, launch: 1 });
  expect(context.pages()).toHaveLength(1);
  expect(new URL(page.url()).pathname).toBe("/console");
  expect(new URL(page.url()).hash).toBe("");
});

for (const mismatch of [false, true])
  test(`lost confirmation response needs explicit recovery and matching native metadata (${mismatch ? "reject" : "accept"})`, async ({
    page,
    context,
    baseURL,
  }) => {
    const { counts } = await installManagedApi(context, baseURL!, { lost: true, mismatch });
    await goToFeishuProvider(page);
    await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
    await expect(page.getByRole("button", { name: "Check and continue" })).toBeEnabled();
    expect(counts.launch).toBe(0);
    await page.reload();
    await expect(page.getByRole("status")).toContainText("Managed launch paused");
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    expect(counts.authorize).toBe(1); // reload does not re-confirm or launch.
    await page.getByRole("button", { name: "Check and continue" }).click();
    if (mismatch) {
      await page.getByText("Diagnostic details", { exact: true }).last().click();
      await expect(page.getByText(/managed_preparation_mismatch/u)).toBeVisible();
      expect(counts.validate).toBe(0);
      expect(counts.launch).toBe(0);
    } else {
      await expectFeishuConnection(page);
      expect(counts.launch).toBe(1);
    }
    expect(counts.authorize).toBe(2);
  });

test("expired Console setup is not confused with account login or masked by old readback", async ({
  page,
  context,
  baseURL,
}) => {
  const { counts } = await installManagedApi(context, baseURL!, { stale: true });
  await goToFeishuProvider(page);
  await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The local connection needs to be renewed");
  await page.getByText("Diagnostic details", { exact: true }).click();
  await expect(page.getByText(/treq_stale/u)).toBeVisible();
  expect(counts.readback).toBe(0);
  expect(counts.reconcile).toBe(0);
  expect(counts.launch).toBe(0);
  expect(context.pages()).toHaveLength(1);
});

test("unknown validation pauses without launching or automatically retrying", async ({
  page,
  context,
  baseURL,
}) => {
  const { counts } = await installManagedApi(context, baseURL!, { validationUnknown: true });
  await goToFeishuProvider(page);
  await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The result has not been confirmed");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect.poll(() => counts.reconcile).toBeGreaterThan(1);
  expect(counts.validate).toBe(1);
  expect(counts.launch).toBe(0);
});

for (const fundingFailure of ["managed_trial_not_enabled", "managed_balance_exhausted"] as const)
  test(`Credit recovery preserves the original preparation and requires explicit continue: ${fundingFailure}`, async ({
    page,
    context,
    baseURL,
  }) => {
    const f = await installManagedApi(context, baseURL!, { fundingFailure });
    await goToFeishuProvider(page);
    await page.getByRole("button", { name: "Launch and continue", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Top up or use your own model endpoint");
    expect(f.counts.authorize).toBe(1);
    expect(f.counts.launch).toBe(0);
    const form = page.getByRole("dialog", { name: /New project/ });
    await expect(form.getByRole("button", { name: "View Credits", exact: true })).toHaveCount(0);
    await page.getByRole("alert").getByRole("button", { name: "Top up", exact: true }).click();
    const credits = page.getByRole("dialog", { name: "Credits", exact: true });
    await expect(credits).toBeVisible();
    await credits.getByRole("button", { name: "¥0.10 10 Credits", exact: true }).click();
    await expect(credits.getByRole("link", { name: "Pay with Alipay" })).toBeVisible();
    // Fake signed-receipt projection only. Never open the actual payment endpoint.
    f.confirmPayment();
    await expect(credits.getByText("Credits added", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(credits.getByText("10", { exact: true })).toBeVisible();
    expect(f.counts).toMatchObject({ prepare: 1, authorize: 1, validate: 0, launch: 0 });
    await credits.getByRole("button", { name: "Close", exact: true }).click();
    await expect(form).toBeVisible();
    expect(f.counts.launch).toBe(0);
    await form.getByRole("button", { name: "Check and continue", exact: true }).click();
    await expectFeishuConnection(page);
    expect(f.counts).toMatchObject({ prepare: 1, authorize: 2, validate: 1, launch: 1 });
    expect(f.preparations).toHaveLength(1);
    expect(f.folderInputs).toHaveLength(1);
    expect(f.preparations[0]).toMatchObject({
      display_name: "trial",
      workspace_path: "/workspace/Tenso/trial",
    });
  });
