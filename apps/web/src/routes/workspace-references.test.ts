import { describe, expect, it } from "vitest";
import type { ReferenceFileProjection } from "@tutti/api-client";

import {
  referenceFolderGroup,
  referenceRowName,
  referenceSummaryDetail,
} from "./workspace-references.js";

function referenceWithSummary(
  summary: NonNullable<ReferenceFileProjection["summary"]>,
): ReferenceFileProjection {
  return {
    path: "docs/reference/files/brief.md",
    name: "brief.md",
    category: "file",
    size_bytes: 128,
    text_read: { can_read: true },
    summary,
  };
}

describe("referenceSummaryDetail", () => {
  it("shows an available summary without a failure label", () => {
    expect(
      referenceSummaryDetail(
        referenceWithSummary({
          status: "available",
          text: "A high-level description of the uploaded brief.",
        }),
      ),
    ).toEqual({ summary: "A high-level description of the uploaded brief." });
  });

  it("does not expose an unavailable reason in the References UI", () => {
    expect(
      referenceSummaryDetail(
        referenceWithSummary({
          status: "unavailable",
          unavailable_reason: "provider diagnostic that should stay internal",
        }),
      ),
    ).toEqual({ summaryStatus: "Summary could not be generated" });
  });
});

describe("shared reference folders", () => {
  it("keeps upload partitions flat and groups semantic folders", () => {
    const uploaded = referenceWithSummary({ status: "missing" });
    const nested: ReferenceFileProjection = {
      ...uploaded,
      path: "docs/reference/reports/weekly/summary.md",
      name: "summary.md",
    };

    expect(referenceFolderGroup(uploaded)).toBeUndefined();
    expect(referenceRowName(uploaded)).toBe("brief.md");
    expect(referenceFolderGroup(nested)).toBe("reports");
    expect(referenceRowName(nested)).toBe("weekly/summary.md");
  });

  it("treats a legacy tutti directory as an ordinary folder", () => {
    const legacy: ReferenceFileProjection = {
      ...referenceWithSummary({ status: "missing" }),
      path: "docs/reference/tutti/archive.md",
      name: "archive.md",
    };

    expect(referenceFolderGroup(legacy)).toBe("tutti");
    expect(referenceRowName(legacy)).toBe("archive.md");
  });
});
