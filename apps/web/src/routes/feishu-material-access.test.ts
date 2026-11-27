import { describe, expect, it } from "vitest";
import { readMaterialAccessRequest } from "./feishu-material-access.js";

describe("material access intent", () => {
  it("accepts only a single opaque request and never a locator", () => {
    const ref = `ref_auth_${"a".repeat(32)}`;
    expect(readMaterialAccessRequest(`?project=fixture&access_request=${ref}`)).toBe(ref);
    for (const search of [
      "",
      "?access_request=docx",
      "?access_request=https://feishu.cn/wiki/Node",
      `?access_request=${ref}&access_request=${ref}`,
      `?access_request=${ref}x`,
    ])
      expect(readMaterialAccessRequest(search)).toBeUndefined();
  });
});
