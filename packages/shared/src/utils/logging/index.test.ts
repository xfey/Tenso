import { describe, expect, it } from "vitest";

import {
  createRuntimeLogEntry,
  serializeRuntimeErrorLog,
  serializeRuntimeLogLine,
  serializeRuntimeRequestLog,
} from "./index.js";

const now = () => new Date("2026-06-16T10:00:00.000Z");

describe("runtime logging", () => {
  it("serializes redacted structured log entries", () => {
    const line = serializeRuntimeLogLine({
      level: "info",
      service: "tutti-host",
      component: "run-pipeline",
      message: "Run stage completed",
      fields: {
        activity_ref: "act_01TEST",
        token: "host_connection_token=example-host-token",
        path: "/Users/example/project/.git/config",
      },
      now,
    });

    expect(JSON.parse(line)).toEqual({
      level: "info",
      time: "2026-06-16T10:00:00.000Z",
      service: "tutti-host",
      component: "run-pipeline",
      message: "Run stage completed",
      activity_ref: "act_01TEST",
      token: "host_connection_token=[REDACTED:host_secret]",
      path: "[REDACTED:local_path]",
    });
  });

  it("prevents fields from overriding reserved log keys", () => {
    expect(
      createRuntimeLogEntry({
        level: "warn",
        service: "tutti-relay",
        component: "http",
        message: "Request failed",
        fields: {
          level: "info",
          message: "override",
        },
        now,
      }),
    ).toMatchObject({
      level: "warn",
      message: "Request failed",
      field_level: "info",
      field_message: "override",
    });
  });

  it("redacts request URLs and headers", () => {
    expect(
      serializeRuntimeRequestLog({
        id: "req-1",
        method: "GET",
        url: "/api/v1/join/example-join-token/accept",
        headers: {
          authorization: "Bearer example-token",
          cookie: "tutti_session=example-session",
        },
      }),
    ).toEqual({
      id: "req-1",
      method: "GET",
      url: "/api/v1/join/[REDACTED:join_token]/accept",
      headers: {
        authorization: "[REDACTED:bearer_token]",
        cookie: "[REDACTED:cookie]",
      },
    });
  });

  it("redacts host-local setup tokens in request URLs", () => {
    expect(
      serializeRuntimeRequestLog({
        id: "req-2",
        method: "GET",
        url: "/setup?token=example-runtime-token",
      }),
    ).toEqual({
      id: "req-2",
      method: "GET",
      url: "/setup?token=[REDACTED:runtime_token]",
    });
  });

  it("redacts error messages and stacks", () => {
    const error = new Error("failed near /Users/example/.tutti/auth.json");
    error.stack = "Error: failed near /Users/example/.tutti/auth.json";

    expect(serializeRuntimeErrorLog(error)).toEqual({
      name: "Error",
      type: "Error",
      message: "failed near [REDACTED:local_path]",
      stack: "Error: failed near [REDACTED:local_path]",
    });
  });
});
