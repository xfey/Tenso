import { describe, expect, it } from "vitest";

import {
  REDACTION_FIXTURES,
  REDACTION_LABELS,
  redactAndTruncateText,
  redactError,
  redactText,
  redactValue,
} from "./index.js";

describe("redaction", () => {
  it("redacts required fixture samples", () => {
    for (const fixture of REDACTION_FIXTURES) {
      const redacted = redactText(fixture);

      expect(redacted).not.toContain("sk-proj-example-secret");
      expect(redacted).not.toContain("example-token");
      expect(redacted).not.toContain("example-session");
      expect(redacted).not.toContain("example-join-token");
      expect(redacted).not.toContain("example-runtime-token");
      expect(redacted).not.toContain("example-host-token");
      expect(redacted).not.toContain("example-host-secret");
      expect(redacted).not.toContain("/Users/example");
      expect(redacted).not.toContain("OPENAI_API_KEY=example");
    }
  });

  it("redacts nested objects by key and string content", () => {
    expect(
      redactValue({
        credential_ref: "machine-local-ref",
        openai_api_key: "plain-secret",
        nested: {
          join_token: "join-token",
          message: "Cookie: tutti_session=example-session",
        },
      }),
    ).toEqual({
      credential_ref: "machine-local-ref",
      openai_api_key: REDACTION_LABELS.providerApiKey,
      nested: {
        join_token: REDACTION_LABELS.joinToken,
        message: `Cookie: ${REDACTION_LABELS.cookie}`,
      },
    });
  });

  it("redacts join accept URLs without dropping route context", () => {
    expect(redactText("POST /api/v1/join/example-join-token/accept")).toBe(
      `POST /api/v1/join/${REDACTION_LABELS.joinToken}/accept`,
    );
    expect(redactText("http://127.0.0.1:4370/api/v1/join/example-join-token/accept")).toBe(
      `https://[REDACTED:host]/api/v1/join/${REDACTION_LABELS.joinToken}/accept`,
    );
  });

  it("redacts host-local setup runtime tokens without dropping route context", () => {
    expect(redactText("GET /setup?token=example-runtime-token")).toBe(
      `GET /setup?token=${REDACTION_LABELS.runtimeToken}`,
    );
    expect(redactText("http://127.0.0.1:4371/setup?token=example-runtime-token")).toBe(
      `http://127.0.0.1:4371/setup?token=${REDACTION_LABELS.runtimeToken}`,
    );
    expect(
      redactText(
        "https://opaque.preview.tenso.work/__tutti_preview_bootstrap#token=example-preview-token",
      ),
    ).toBe(
      `https://opaque.preview.tenso.work/__tutti_preview_bootstrap#token=${REDACTION_LABELS.bearerToken}`,
    );
    expect(redactText("tutti_preview_session=example-preview-session")).toBe(
      `tutti_preview_session=${REDACTION_LABELS.cookie}`,
    );
  });

  it("redacts errors", () => {
    const error = new Error(
      "failed with sk-proj-example-secret at /Users/example/project/.git/config",
    );
    const redacted = redactError(error);

    expect(redacted).toMatchObject({
      name: "Error",
      message: `failed with ${REDACTION_LABELS.providerApiKey} at ${REDACTION_LABELS.localPath}`,
    });
  });

  it("redacts before truncating", () => {
    const redacted = redactAndTruncateText(
      "token sk-proj-example-secret path /Users/example/project/.git/config",
      48,
    );

    expect(redacted).not.toContain("sk-proj-example-secret");
    expect(redacted).not.toContain("/Users/example");
    expect(redacted.length).toBeLessThanOrEqual(48);
  });
});
