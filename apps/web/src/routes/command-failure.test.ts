import { expect, it } from "vitest";
import { TuttiApiError } from "@tutti/api-client";
import { commandFailureNotice, commandWasRejected } from "./command-failure.js";
import { unconfirmedSubmission } from "./submission-observation.js";

it("separates explicit access refusal from lost command acceptance without exposing response text", () => {
  const denied = new TuttiApiError({
    code: "forbidden",
    message: "private response",
    statusCode: 403,
    retryable: false,
  });
  expect(commandWasRejected(denied)).toBe(true);
  expect(commandFailureNotice(denied, "zh-Hans").title).toBe("请求未被接收");
  expect(commandFailureNotice(denied, "zh-Hans").message).toContain("项目负责人");
  expect(JSON.stringify(commandFailureNotice(denied, "en"))).not.toContain("private response");
  expect(commandFailureNotice(new Error("response lost"), "zh-Hans").message).toContain(
    "暂勿重复执行",
  );
  const busy = new TuttiApiError({
    code: "too_many_requests",
    message: "busy",
    statusCode: 429,
    retryable: true,
  });
  expect(unconfirmedSubmission(busy, true, "command_fixture")).toBeNull();
});
