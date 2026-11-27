import { actionFailurePresentation } from "./action-failure-presentation.js";
import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { RuntimeFailureSchema } from "../schemas/api/operation-status.js";
import {
  failurePresentation,
  failureReason,
  resolveFailureLocale,
} from "./failure-presentation.js";

describe("failure facts and personal presentation", () => {
  it("distinguishes account authorization, document sharing and missing access cards", () => {
    for (const locale of ["en", "zh-Hans"] as const) {
      for (const code of [
        "reference_authorization_required",
        "feishu_user_authorization_required",
        "document_wiki_authorization_required",
      ]) {
        const view = actionFailurePresentation({ code, status: 403 }, locale);
        expect(view).toMatch(/project owner.*authorize|项目负责人授权/);
        expect(view).not.toMatch(/original access request|原授权入口/);
      }
      for (const code of [
        "reference_drive_forbidden",
        "feishu_docx_access_denied",
        "document_wiki_access_denied",
      ]) {
        const view = actionFailurePresentation({ code, status: 403 }, locale);
        expect(view).toMatch(/document owner|文档所有者/);
        expect(view).not.toMatch(/authorize|授权入口|重新登录/);
      }
      const delivery = actionFailurePresentation(
        { code: "reference_authorization_delivery_failed", status: 503 },
        locale,
      );
      expect(delivery).toMatch(/could not be delivered|未能送达/);
      expect(delivery).toMatch(/support|支持/);
      expect(delivery).not.toMatch(/Review access|原授权入口|authorize the document/);
      const permission = actionFailurePresentation(
        { code: "feishu_permission_missing", status: 403 },
        locale,
      );
      expect(permission).toMatch(/app|应用/);
      expect(permission).toMatch(/support|支持/);
      const temporary = actionFailurePresentation(
        { code: "feishu_user_token_refresh_unavailable", status: 503 },
        locale,
      );
      expect(temporary).toMatch(/Try again later|稍后重试/);
      expect(temporary).not.toMatch(/authorize|sign in|授权|登录/);
    }
  });
  it("explains oversized model requests without suggesting a blind retry", () => {
    for (const locale of ["en", "zh-Hans"] as const) {
      const view = failurePresentation({
        code: "provider_request_too_large",
        phase: "recovering",
        locale,
        retryAvailable: true,
      });
      expect(view.description).toMatch(/request size limit|请求大小/);
      expect(view.guidance).toMatch(/Contact support|联系支持/);
      expect(view.guidance).not.toMatch(/use Retry|点击重试|充值|credit/);
      expect(view.impact).toMatch(/No automatic rollback|没有自动回退/);
    }
  });
  it("explains request rejection separately from invalid output and content refusal", () => {
    for (const locale of ["en", "zh-Hans"] as const) {
      const view = failurePresentation({
        code: "provider_request_rejected",
        phase: "executing",
        locale,
        retryAvailable: true,
      });
      expect(view.reason).toBe("provider_request_rejected");
      expect(view.description).toMatch(/model service rejected|模型服务拒绝/);
      expect(view.guidance).toMatch(/existing result|已有结果/);
      expect(view.guidance).toMatch(/Retry|重试/);
      expect(view.impact).toMatch(/No automatic rollback|没有自动回退/);
      const withoutRetry = failurePresentation({ code: "provider_request_rejected", locale });
      expect(withoutRetry.guidance).toMatch(/Contact support|联系支持/);
      expect(withoutRetry.guidance).not.toMatch(/automatically repeated|自动重复|已自动重试/);
      expect(withoutRetry.guidance).not.toMatch(/use Retry|点击重试/);
    }
  });
  it("explains format recovery without asking users to change their requirements", () => {
    const submission = failurePresentation({
      code: "provider_invalid_response",
      context: "submission",
      locale: "zh-Hans",
    });
    expect(submission.reason).toBe("provider_output_invalid");
    expect(submission.guidance).toContain("无需");
    expect(submission.guidance).not.toContain("Scratchpad");
    const run = failurePresentation({
      code: "provider_output_invalid",
      phase: "finalizing",
      locale: "zh-Hans",
      retryAvailable: true,
    });
    expect(run.description).toContain("结果整理");
    expect(run.impact).toContain("可能已包含");
    expect(run.guidance).toContain("重试按钮");
    expect(run.description + run.guidance).not.toContain("已自动重试");
  });

  it("does not infer wallet ownership from an upstream quota refusal", () => {
    const view = failurePresentation({
      code: "provider_quota_or_billing_required",
      access: "managed",
      locale: "zh-Hans",
    });
    expect(view.description).not.toMatch(/余额不足|充值/);
    expect(view.guidance).toContain("若仍有余额");
    const member = failurePresentation({
      code: "provider_auth_invalid",
      access: "managed",
      canManage: false,
    });
    expect(member.guidance).toContain("project owner");
    expect(
      failurePresentation({ code: "provider_auth_invalid", access: "byok" }).guidance,
    ).toContain("provider settings");
  });
  it("keeps unknown execution conservative and does not grant Retry", () => {
    const view = failurePresentation({
      code: "codex_app_server_turn_state_unknown",
      locale: "zh-Hans",
    });
    expect(view.reason).toBe("provider_turn_unknown");
    expect(view.guidance).toContain("没有自动重复");
    expect(view.impact).toContain("没有自动回退");
    expect(view.guidance).not.toContain("下方的重试按钮");
    expect(failureReason("sk-secret arbitrary error")).toBe("internal_error");
  });
  it("explains an unconfirmed timed-out turn without inviting a repeat", () => {
    for (const locale of ["en", "zh-Hans"] as const) {
      const view = failurePresentation({
        code: "provider_turn_timeout",
        context: "run",
        locale,
        retryAvailable: false,
      });
      expect(view.reason).toBe("provider_turn_timeout");
      expect(view.description).toMatch(/time limit|超时/);
      expect(view.guidance).toMatch(/not been automatically repeated|没有自动重复/);
      expect(view.guidance).not.toMatch(/use Retry|重试按钮/);
      expect(view.impact).toMatch(/No automatic rollback|没有自动回退/);
    }
  });
  it("switches presentation without changing immutable runtime facts", () => {
    const failure = Object.freeze({
      code: "provider_output_invalid",
      phase: "finalizing" as const,
    });
    const before = JSON.stringify(failure);
    expect(failurePresentation({ ...failure, locale: "en" }).phase).toBe("Preparing the result");
    expect(failurePresentation({ ...failure, locale: "zh-Hans" }).phase).toBe("整理结果");
    expect(JSON.stringify(failure)).toBe(before);
    expect(Value.Check(RuntimeFailureSchema, failure)).toBe(true);
    expect(Value.Check(RuntimeFailureSchema, { ...failure, raw_response: "private" })).toBe(false);
  });
  it("uses explicit personal language before system language", () => {
    expect(resolveFailureLocale("en", ["zh-CN"])).toBe("en");
    expect(resolveFailureLocale("system", ["zh-CN", "en-US"])).toBe("zh-Hans");
    expect(resolveFailureLocale("system", ["fr-FR", "zh-CN"])).toBe("en");
    expect(resolveFailureLocale(undefined, [])).toBe("en");
  });
  it("separates submission and task execution consequences", () => {
    expect(
      failurePresentation({ code: "provider_output_invalid", context: "submission" }).impact,
    ).toContain("did not start");
    expect(
      failurePresentation({ code: "provider_output_invalid", context: "run" }).impact,
    ).toContain("may already contain changes");
  });
});

it("describes Host startup and Relay failures instead of a form conflict", () => {
  expect(
    actionFailurePresentation(
      { code: "existing_server_unhealthy", status: 422 },
      "zh-Hans",
      "create",
    ),
  ).toContain("项目未能完成启动");
  expect(
    actionFailurePresentation({ code: "relay_unavailable", status: 503 }, "zh-Hans"),
  ).toContain("无法连接 Tenso 服务器");
});
