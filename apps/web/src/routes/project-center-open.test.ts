import { TuttiApiError } from "@tutti/api-client";
import { describe, expect, it } from "vitest";

import { projectOpenErrorNotice } from "./project-center-open.js";

describe("Project Center open errors", () => {
  it("explains the membership recovery path without exposing the raw Relay error", () => {
    expect(
      projectOpenErrorNotice(
        new TuttiApiError({
          statusCode: 403,
          code: "project_membership_required",
          message: "Relay account is not a member of this project",
          retryable: false,
        }),
      ),
    ).toEqual({
      tone: "warning",
      title: "Join this project first",
      titleCopy: { source: "Join this project first" },
      messageCopy: {
        source: "Use the project invitation to join with this account.",
      },
      message: "Use the project invitation to join with this account.",
    });
  });

  it("keeps the generic notice for unrelated failures", () => {
    expect(projectOpenErrorNotice(new Error("Network unavailable"))).toEqual({
      tone: "error",
      title: "Project open failed",
      titleCopy: { source: "Project open failed" },
      failure: { facts: {}, context: "request" },
    });
  });
});
