import { expect, it, vi } from "vitest";
import { createRelayProjectRef } from "@tutti/shared/ids";
import { readAccountProjects } from "./account-projects.js";
import type { TuttiApiFetch } from "./http.js";

const project = {
  relay_project_ref: createRelayProjectRef(),
  display_name: "Team",
  surface: "feishu",
  role: "owner",
  host_status: "offline",
};
const response = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

it("reads account metadata with credentials and cancellation, never a caller-supplied identity", async () => {
  const signal = new AbortController().signal;
  const body = { projects: [project], truncated: false };
  const fetch = vi.fn<TuttiApiFetch>().mockResolvedValue(response(body));
  expect(
    await readAccountProjects(
      { baseUrl: "https://tutti.test", credentials: "include", fetch },
      signal,
    ),
  ).toEqual(body);
  expect(fetch).toHaveBeenCalledWith(
    "https://tutti.test/api/v1/account/projects",
    expect.objectContaining({ credentials: "include", signal }),
  );
  expect(fetch.mock.calls[0]?.[1]?.body).toBeUndefined();
});

it.each([
  { projects: [{ ...project, workspace_url: "/forbidden" }], truncated: false },
  { projects: [{ ...project, surface: "another" }], truncated: false },
  { projects: Array.from({ length: 101 }, () => project), truncated: true },
  { projects: [] },
])("rejects malformed navigation metadata", async (body) => {
  await expect(
    readAccountProjects({
      baseUrl: "https://tutti.test",
      fetch: vi.fn().mockResolvedValue(response(body)),
    }),
  ).rejects.toThrow("Project list unavailable.");
});
