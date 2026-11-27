import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  FeishuUserCredentialHandoffResponseSchema,
  FeishuUserCredentialHandoffSchema,
} from "./feishu-user-credentials.js";

describe("Feishu user credential internal schemas", () => {
  it("accepts a bounded secret-bearing handoff only for an open_id subject", () => {
    const handoff = {
      version: 1,
      installation_ref: "feishu_installation_fixture",
      external_subject_ref: "open_id:ou_user_fixture",
      access_token: "access-token-fixture",
      refresh_token: "refresh-token-fixture",
      access_expires_at: "2026-09-03T02:00:00.000Z",
      refresh_expires_at: "2026-10-03T00:00:00.000Z",
      scopes: ["docx:document:readonly"],
      authorized_at: "2026-09-03T00:00:00.000Z",
    };
    expect(Value.Check(FeishuUserCredentialHandoffSchema, handoff)).toBe(true);
    expect(
      Value.Check(FeishuUserCredentialHandoffSchema, {
        ...handoff,
        external_subject_ref: "user_id:private-user",
      }),
    ).toBe(false);
    expect(
      Value.Check(FeishuUserCredentialHandoffSchema, {
        ...handoff,
        external_subject_ref: "open_id:not a valid id",
      }),
    ).toBe(false);
    expect(
      Value.Check(FeishuUserCredentialHandoffSchema, {
        ...handoff,
        access_token: "bad\ntoken",
      }),
    ).toBe(false);
  });

  it("keeps the internal response free of token values and identity", () => {
    expect(
      Value.Check(FeishuUserCredentialHandoffResponseSchema, {
        credential_ref: "feishu_user_0123456789abcdef01234567",
        updated_at: "2026-09-03T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuUserCredentialHandoffResponseSchema, {
        credential_ref: "feishu_user_0123456789abcdef01234567",
        updated_at: "2026-09-03T00:00:00.000Z",
        access_token: "must-not-project",
      }),
    ).toBe(false);
  });
});
