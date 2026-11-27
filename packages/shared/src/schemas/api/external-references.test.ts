import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { parseFeishuDocumentUrl } from "./feishu-documents.js";
import {
  ExternalReferenceDescriptorSchema,
  parseFeishuExternalReferenceInput,
  RegisterExternalReferenceBodySchema,
} from "./external-references.js";
import { hasFeishuDriveDownloadCapability } from "./platform-sessions.js";
import { MessageRefsSchema } from "./messages.js";

describe("external source locators", () => {
  it("isolates opaque authorization status from legacy registration intents", () => {
    const authorization_ref = `ref_auth_${"a".repeat(32)}`;
    expect(Value.Check(RegisterExternalReferenceBodySchema, { authorization_ref })).toBe(true);
    for (const value of [
      { authorization_ref, document_url: "https://feishu.cn/wiki/Node" },
      { authorization_ref, submission_ref: `ref_submission_${"b".repeat(32)}` },
      { authorization_ref: "not-a-ref" },
      { authorization_ref, role: "owner" },
    ])
      expect(Value.Check(RegisterExternalReferenceBodySchema, value)).toBe(false);
  });
  it("bounds answer read-source hints and rejects locators or duplicate sources", () => {
    const sources = Array.from(
      { length: 16 },
      (_, index) => `external_ref_${index.toString(16).padStart(32, "0")}`,
    );
    expect(Value.Check(MessageRefsSchema, { external_reference_reads: sources })).toBe(true);
    for (const invalid of [
      [],
      [sources[0], sources[0]],
      [...sources, `external_ref_${"f".repeat(32)}`],
      ["https://feishu.cn/docx/private"],
      ["not-a-source"],
    ]) {
      expect(Value.Check(MessageRefsSchema, { external_reference_reads: invalid })).toBe(false);
    }
  });
  it("separates cloud files from Docx, Wiki and message resources", () => {
    expect(
      parseFeishuExternalReferenceInput(" https://my.feishu.cn/file/FileToken?from=chat#anchor "),
    ).toEqual({ kind: "file", token: "FileToken" });
    expect(parseFeishuDocumentUrl("https://my.feishu.cn/file/FileToken")).toBeNull();
    expect(parseFeishuExternalReferenceInput("AbCdEfGhIjKlMnOpQrStUvWxYz1")?.kind).toBe("docx");
    expect(parseFeishuExternalReferenceInput("https://tenant.larksuite.com/wiki/Node")?.kind).toBe(
      "wiki",
    );
    expect(
      Value.Check(ExternalReferenceDescriptorSchema, {
        source_ref: `external_ref_${"a".repeat(32)}`,
        kind: "feishu_drive_file",
        name: "Cloud file",
        created_at: "2026-09-09T00:00:00.000Z",
      }),
    ).toBe(true);
  });
  it.each([
    "FileToken",
    "https://feishu.cn.evil.test/file/T",
    "https://evil.test/file/T",
    "http://feishu.cn/file/T",
    "https://user@feishu.cn/file/T",
    "https://feishu.cn:8080/file/T",
    "https://feishu.cn/file/../T",
    "https://feishu.cn/file/%2fT",
    "https://feishu.cn/sheets/T",
    "https://feishu.cn/file/T\n",
    `https://feishu.cn/file/${"a".repeat(257)}`,
  ])("rejects unsafe/unsupported input %s", (input) => {
    expect(parseFeishuExternalReferenceInput(input)).toBeNull();
  });
  it("requires one registration intent and accepts only official download capabilities", () => {
    const submission_ref = `ref_submission_${"a".repeat(32)}`;
    expect(Value.Check(RegisterExternalReferenceBodySchema, { submission_ref })).toBe(true);
    expect(
      Value.Check(RegisterExternalReferenceBodySchema, {
        submission_ref,
        document_url: "https://feishu.cn/file/T",
      }),
    ).toBe(false);
    expect(hasFeishuDriveDownloadCapability(["drive:file:download"])).toBe(true);
    expect(hasFeishuDriveDownloadCapability(["drive:drive:readonly"])).toBe(true);
    expect(
      hasFeishuDriveDownloadCapability(["docx:document:readonly", "drive:drive.metadata:readonly"]),
    ).toBe(false);
  });
});
