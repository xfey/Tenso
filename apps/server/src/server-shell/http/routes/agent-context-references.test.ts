import { describe, expect, it } from "vitest";
import { localReferenceProvenance, managedReferencePaths } from "./agent-context-references.js";

describe("local Reference provenance", () => {
  it("requires registered snapshot identity; filenames do not establish provenance", () => {
    const paths = new Set(["docs/reference/files/registered.md"]);
    expect(localReferenceProvenance("docs/reference/files/registered.md", paths)).toEqual({
      origin: "managed_snapshot",
      verification: "local_only",
    });
    for (const path of [
      "docs/reference/cloud/feishu-docx-latest.md",
      "docs/reference/files/ordinary.md",
    ]) {
      expect(localReferenceProvenance(path, paths)).toEqual({
        origin: "local_reference",
        verification: "local_only",
      });
    }
    expect(managedReferencePaths({})).toEqual(new Set());
  });
});
