import { expect, it } from "vitest";
import { TuttiApiError } from "@tutti/api-client";
import { actionFailurePresentation } from "@tutti/shared/utils";
import { actionFailureFacts } from "./action-errors.js";

it("uses bounded reason facts instead of exception/response text", () => {
  const error = new TuttiApiError({
    code: "validation_failed",
    message: "sk-private@example.test",
    statusCode: 422,
    retryable: false,
    requestId: "req_fixture",
    details: { reason_code: "login_attempts_exhausted" },
  });
  const facts = actionFailureFacts(error);
  expect(facts).toEqual({
    code: "login_attempts_exhausted",
    status: 422,
    diagnosticId: "req_fixture",
  });
  expect(actionFailurePresentation(facts, "zh-Hans", "login")).toContain("尝试次数过多");
  expect(JSON.stringify(facts)).not.toContain("private");
  expect(
    actionFailureFacts({
      code: "Bearer secret",
      requestId: "secret@example.test",
      message: "private",
    }),
  ).toEqual({});
});

it("does not mistake upstream credentials for an expired Tenso sign-in", () => {
  const copy = actionFailurePresentation(
    { code: "provider_auth_invalid", status: 401 },
    "zh-Hans",
    "create",
  );
  expect(copy).not.toContain("重新登录");
  expect(copy).toContain("模型");
});

it.each(["en", "zh-Hans"] as const)("keeps unknown command results unknown in %s", (locale) => {
  const create = actionFailurePresentation({}, locale, "create");
  expect(create).toContain(locale === "en" ? "not confirmed" : "暂未确认");
  const preview = actionFailurePresentation({}, locale, "preview");
  expect(preview).toContain(locale === "en" ? "existing task result is unchanged" : "已有任务结果");
  const abort = actionFailurePresentation({ code: "request_aborted" }, locale);
  expect(abort).toContain(locale === "en" ? "may have been accepted" : "可能已经接收");
});

it.each(["en", "zh-Hans"] as const)(
  "keeps failed account reads separate from writes in %s",
  (locale) => {
    const credit = actionFailurePresentation({ status: 503 }, locale, "credit_read");
    expect(credit).toContain(locale === "en" ? "balance is unknown, not zero" : "不表示余额为零");
    expect(credit).not.toContain(locale === "en" ? "Project creation" : "项目是否创建");
    const account = actionFailurePresentation({ code: "request_aborted" }, locale, "account_read");
    expect(account).toContain(locale === "en" ? "Account information" : "账号信息");
    expect(account).not.toContain(locale === "en" ? "may have been accepted" : "可能已经接收");
    const expired = actionFailurePresentation({ status: 401 }, locale, "credit_read");
    expect(expired).toContain(locale === "en" ? "Sign in again" : "重新登录");
  },
);

it.each([
  ["upload_empty", "empty", "为空"],
  ["upload_storage_unavailable", "storage", "存储"],
  ["skill_already_installed", "already installed", "已经安装"],
  ["artifact_inspector_changed", "page changed", "页面在选取后"],
  ["host_busy", "still working", "仍在工作"],
  ["ENOSPC", "disk space", "磁盘空间"],
  ["login_code_delivery_failed", "could not be sent", "未能发送"],
])("explains the observed %s fact", (code, en, zh) => {
  expect(actionFailurePresentation({ code }, "en")).toContain(en);
  expect(actionFailurePresentation({ code }, "zh-Hans")).toContain(zh);
});
