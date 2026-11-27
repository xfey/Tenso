import { describe, expect, it } from "vitest";

import { createRedactedLoggerOptions, serializeRequestLog } from "./logger.js";

describe("host logger redaction", () => {
  it("redacts request URL and headers", () => {
    expect(
      serializeRequestLog({
        id: "req-1",
        method: "GET",
        url: "/join/example-join-token",
        headers: {
          authorization: "Bearer example-token",
          cookie: "tutti_session=example-session",
        },
      }),
    ).toEqual({
      id: "req-1",
      method: "GET",
      url: "/join/[REDACTED:join_token]",
      headers: {
        authorization: "[REDACTED:bearer_token]",
        cookie: "[REDACTED:cookie]",
      },
    });
  });

  it("uses unified service and component fields", () => {
    expect(createRedactedLoggerOptions("tutti-host")).toMatchObject({
      messageKey: "message",
      base: {
        service: "tutti-host",
        component: "http",
      },
    });
  });

  it("can direct host request logs to a file", () => {
    expect(createRedactedLoggerOptions("tutti-host", { file: "/tmp/tutti-host.log" })).toMatchObject({
      file: "/tmp/tutti-host.log",
    });
  });
});
