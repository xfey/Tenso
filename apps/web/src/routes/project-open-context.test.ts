import { describe, it, expect } from "vitest";
import { createRelayProjectRef, relayProjectRouteSegment } from "@tutti/shared/ids";
import { projectBrowserHandoff, projectOpenTarget } from "./project-open-context.js";

describe("browser handoff", () => {
  it("keeps the exact result and selected file without carrying credentials", () => {
    const project = createRelayProjectRef();
    const path = `/projects/${relayProjectRouteSegment(project)}/artifacts?result=run_result_example&file=outputs%2Freport.md&token=private`;
    const handoff = new URL(projectBrowserHandoff(project, path), "https://tenso.work");
    expect(handoff.searchParams.get("next")).toBe(path.split("&token=")[0]);
    expect(projectOpenTarget(project, handoff.searchParams.get("next"))).toBe(
      path.split("&token=")[0],
    );
  });
  it("rejects cross-project, external and unknown targets", () => {
    const project = createRelayProjectRef();
    for (const candidate of [
      "https://evil.test",
      "//evil.test",
      `/projects/${relayProjectRouteSegment(createRelayProjectRef())}/artifacts`,
      `/projects/${relayProjectRouteSegment(project)}/../../account`,
      `/projects/${relayProjectRouteSegment(project)}/admin`,
    ])
      expect(projectOpenTarget(project, candidate)).toBeNull();
  });
});
