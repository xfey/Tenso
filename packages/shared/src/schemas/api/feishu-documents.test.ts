import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import {
  parseFeishuDocumentUrl,
  parseFeishuDocxUrl,
  ConnectFeishuDocumentBodySchema,
} from "./feishu-documents.js";
import { hasFeishuWikiReadCapability } from "./platform-sessions.js";

const id = "AbCdEfGhIjKlMnOpQrStUvWxYz1";
describe("Feishu document browser contract", () => {
  it("distinguishes Wiki nodes without assuming Docx length and keeps the direct parser strict", () => {
    expect(parseFeishuDocumentUrl("https://my.feishu.cn/wiki/WikiNode#section")).toEqual({
      kind: "wiki",
      token: "WikiNode",
    });
    expect(parseFeishuDocumentUrl(`https://my.feishu.cn/wiki/${"x".repeat(999)}`)?.kind).toBe(
      "wiki",
    );
    expect(parseFeishuDocumentUrl(`https://my.feishu.cn/wiki/${"x".repeat(1000)}`)).toBeNull();
    expect(parseFeishuDocumentUrl(`https://my.feishu.cn/docx/${id}`)).toEqual({
      kind: "docx",
      token: id,
    });
    for (const scope of ["wiki:node:read", "wiki:wiki:readonly", "wiki:wiki"])
      expect(hasFeishuWikiReadCapability([scope])).toBe(true);
    expect(hasFeishuWikiReadCapability(["docx:document:readonly", "wiki:space:read"])).toBe(false);
  });
  it.each([
    `https://tenant.feishu.cn/docx/${id}`,
    `https://feishu.cn/docx/${id}?from=share`,
    ` https://tenant.larksuite.com:443/docx/${id}/#section `,
  ])("parses an exact standard Docx locator: %s", (url) => {
    expect(parseFeishuDocxUrl(url)).toBe(id);
  });
  it.each([
    `http://tenant.feishu.cn/docx/${id}`,
    `https://tenant.feishu.cn.evil.test/docx/${id}`,
    `https://feishu.cn@evil.test/docx/${id}`,
    `https://user@feishu.cn/docx/${id}`,
    `https://tenant.feishu.cn:444/docx/${id}`,
    `https://tenant.feishu.cn/wiki/${id}`,
    `https://tenant.feishu.cn/docx/${id}/extra`,
    `https://feishu.cn/docx/%41${id.slice(1)}`,
    `https://feishu.cn/docx/${id}\n`,
    `https://feishu.cn/docx/${id}?${"a".repeat(2048)}`,
  ])("rejects unsafe or unsupported link: %s", (url) => {
    expect(parseFeishuDocxUrl(url)).toBeNull();
  });
  it("rejects caller-supplied authority and credentials", () => {
    const body = { document_url: `https://feishu.cn/docx/${id}` };
    expect(Value.Check(ConnectFeishuDocumentBodySchema, body)).toBe(true);
    expect(Value.Check(ConnectFeishuDocumentBodySchema, { ...body, role: "owner" })).toBe(false);
    expect(Value.Check(ConnectFeishuDocumentBodySchema, { ...body, access_token: "secret" })).toBe(
      false,
    );
  });
});
