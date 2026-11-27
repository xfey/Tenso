import { expect, it } from "vitest";
import { createRelayProjectRef } from "@tutti/shared/ids";
import { mapAccountProject } from "./project-center.js";

it("only offers Open for online Standalone projects", () => {
  for (const surface of ["standalone", "feishu"] as const) {
    for (const host_status of ["online", "offline", "unknown"] as const) {
      const mapped = mapAccountProject({
        relay_project_ref: createRelayProjectRef(),
        display_name: "Team",
        surface,
        role: "owner",
        host_status,
      });
      expect(mapped.canOpen).toBe(surface === "standalone" && host_status === "online");
      expect(mapped.surface).toBe(surface);
      expect(mapped.membershipLabel).toBe("Owner");
    }
  }
});
