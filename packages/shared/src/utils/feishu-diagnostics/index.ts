export const FEISHU_DIAGNOSTIC_ID_HEADER = "x-tutti-feishu-diagnostic-id";
export const FEISHU_WEB_RELEASE_HEADER = "x-tutti-feishu-web-release";

const FEISHU_DIAGNOSTIC_ID_PATTERN = /^fdiag_[A-Za-z0-9_-]{16,64}$/u;
const FEISHU_WEB_RELEASE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export type FeishuRequestDiagnostics = {
  diagnosticId: string;
  webRelease: string;
};

export function isFeishuDiagnosticId(value: unknown): value is string {
  return typeof value === "string" && FEISHU_DIAGNOSTIC_ID_PATTERN.test(value);
}

export function isFeishuWebRelease(value: unknown): value is string {
  return typeof value === "string" && FEISHU_WEB_RELEASE_PATTERN.test(value);
}

export function isFeishuRequestDiagnostics(value: unknown): value is FeishuRequestDiagnostics {
  return (
    typeof value === "object" &&
    value !== null &&
    "diagnosticId" in value &&
    "webRelease" in value &&
    isFeishuDiagnosticId(value.diagnosticId) &&
    isFeishuWebRelease(value.webRelease)
  );
}
