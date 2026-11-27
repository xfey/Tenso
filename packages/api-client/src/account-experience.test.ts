import { expect, it } from "vitest";
import { createIdempotencyKey } from "@tutti/shared/ids";
import {
  readAccountInvitations,
  changeAccountProfile,
  readCreditHistory,
} from "./account-experience.js";
import type { TuttiApiFetch } from "./http.js";
it("rejects incompatible account responses before they reach the application shell", async () => {
  const fetch: TuttiApiFetch = () =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ emails: [], link: null })),
    });
  await expect(readAccountInvitations({ baseUrl: "https://example.test", fetch })).rejects.toThrow(
    "Account response is unavailable",
  );
});
it("uses PATCH for settings without replacing onboarding POST and preserves retry identity", async () => {
  const commands: unknown[] = [],
    id = createIdempotencyKey();
  const fetch: TuttiApiFetch = (_url, init) => {
    expect(init?.method).toBe("PATCH");
    commands.push(JSON.parse(init!.body!) as unknown);
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            version: 1,
            display_name: "Shawn",
            avatar: { kind: "initials", initials: "S", color: "green" },
            can_upload_avatar: false,
            notifications_enabled: true,
          }),
        ),
    });
  };
  const transport = { baseUrl: "https://example.test", fetch, credentials: "include" as const },
    payload = { action: "name" as const, expected_version: 0, display_name: "Shawn" },
    command = { commandId: id, issuedAt: "2026-10-23T00:00:00.000Z" };
  await changeAccountProfile(transport, payload, command);
  await changeAccountProfile(transport, payload, command);
  expect(commands[0]).toEqual(commands[1]);
});
it("keeps credit period and snapshot identity when requesting the next page", async () => {
  const from = "2026-10-01T00:00:00.000Z",
    to = "2026-10-23T00:00:00.000Z";
  const fetch: TuttiApiFetch = (input) => {
    const url = new URL(input);
    expect(url.searchParams.get("offset")).toBe("50");
    expect(url.searchParams.get("snapshot")).toBe(to);
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            from,
            to,
            as_of: to,
            total_microcredits: 0,
            request_count: 0,
            projects: [],
            entries: [],
            next_offset: null,
          }),
        ),
    });
  };
  await readCreditHistory(
    { baseUrl: "https://example.test", fetch },
    { from, to, snapshot: to, offset: 50 },
  );
});
