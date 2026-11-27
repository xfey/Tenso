import { createUiTranslator, type UiCopy } from "@tutti/shared/i18n";
import {
  actionFailurePresentation,
  type ActionFailureFacts,
  type ActionFailureContext,
} from "@tutti/shared/utils";
import { createContext, useContext, useMemo, useState } from "react";
import type { RuntimeFailure } from "@tutti/shared/schemas/api";
import {
  failurePresentation,
  type FailureAccess,
  type FailureContext,
  type FailureLocale,
} from "@tutti/shared/utils";
import { QuietButton } from "./button.js";

export const FailureLocaleContext = createContext<FailureLocale>("en");
export const CreditRecoveryContext = createContext<(() => void) | undefined>(undefined);
export const FailureAccessContext = createContext<{
  access?: FailureAccess | undefined;
  canManage?: boolean | undefined;
  onOpenCredits?: (() => void) | undefined;
}>({});
export const useFailureLocale = () => useContext(FailureLocaleContext);
export function useUiText() {
  const locale = useFailureLocale();
  return useMemo(() => createUiTranslator(locale), [locale]);
}

export type FailureNoticeProps = {
  failure?: RuntimeFailure | undefined;
  code?: string | undefined;
  context?: FailureContext;
  diagnosticId?: string | undefined;
  originalSummary?: string | undefined;
  access?: FailureAccess | undefined;
  canManage?: boolean | undefined;
  retryAvailable?: boolean | undefined;
};

/** Presentation only. No model calls, retries or canonical-state writes. */
export function FailureNotice(props: FailureNoticeProps) {
  const locale = useFailureLocale();
  const access = useContext(FailureAccessContext);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const zh = locale === "zh-Hans";
  const view = failurePresentation({
    ...access,
    ...props,
    code: props.failure?.code ?? props.code,
    phase: props.failure?.phase,
    locale,
  });
  const code = props.code && /^[a-z][a-z0-9_]{0,100}$/u.test(props.code) ? props.code : undefined;
  const id =
    props.diagnosticId && /^[A-Za-z0-9_-]{1,128}$/u.test(props.diagnosticId)
      ? props.diagnosticId
      : undefined;
  const diagnostic = [code, props.failure?.code, props.failure?.phase, id, props.originalSummary]
    .filter(Boolean)
    .join("\n");
  return (
    <div className="failure-notice" role="note">
      <p className="failure-notice-reason">{view.description}</p>
      {view.reason === "internal_error" && props.originalSummary ? (
        <p>{props.originalSummary}</p>
      ) : null}
      {view.phase ? (
        <p>
          {zh ? "发生阶段：" : "Stage: "}
          {view.phase}
        </p>
      ) : null}
      {view.impact ? <p>{view.impact}</p> : null}
      <p>{view.guidance}</p>
      {view.reason === "provider_quota_or_billing_required" &&
      (props.access ?? access.access) === "managed" &&
      (props.canManage ?? access.canManage) === true &&
      access.onOpenCredits ? (
        <QuietButton type="button" onClick={access.onOpenCredits}>
          {zh ? "查看额度" : "View Credits"}
        </QuietButton>
      ) : null}
      {diagnostic ? (
        <details className="failure-notice-details">
          <summary>{zh ? "诊断详情" : "Diagnostic details"}</summary>
          <pre>{diagnostic}</pre>
          <QuietButton
            type="button"
            onClick={() => {
              setCopied(false);
              setCopyFailed(false);
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(diagnostic))
                .then(
                  () => setCopied(true),
                  () => setCopyFailed(true),
                );
            }}
          >
            {copied ? (zh ? "已复制" : "Copied") : zh ? "复制诊断信息" : "Copy diagnostics"}
          </QuietButton>
          {copyFailed ? (
            <p role="status">
              {zh
                ? "无法自动复制，请选择上方文本复制。"
                : "Select the text above to copy it manually."}
            </p>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}

export type ActionFailureNoticeProps = {
  facts: ActionFailureFacts;
  context?: ActionFailureContext;
  /** Explicit renderer-owned copy only; never upstream exception text. */
  copy?: UiCopy;
  onRecovery?: () => void;
};

export function ActionFailureNotice({
  facts,
  context,
  copy,
  onRecovery,
}: ActionFailureNoticeProps) {
  const locale = useFailureLocale();
  const t = useUiText();
  const openCredits = useContext(CreditRecoveryContext);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const zh = locale === "zh-Hans";
  const diagnostic = [facts.code, facts.status, facts.diagnosticId, facts.stage, facts.release]
    .filter((value) => value !== undefined)
    .join("\n");
  return (
    <div className="failure-notice" role="note">
      <p>
        {copy ? t(copy.source, copy.values) : actionFailurePresentation(facts, locale, context)}
      </p>
      {openCredits &&
      context === "create" &&
      ["managed_balance_exhausted", "managed_trial_not_enabled"].includes(facts.code ?? "") ? (
        <QuietButton
          type="button"
          onClick={() => {
            onRecovery?.();
            openCredits();
          }}
        >
          {t("Top up")}
        </QuietButton>
      ) : null}
      {diagnostic ? (
        <details className="failure-notice-details">
          <summary>{zh ? "诊断详情" : "Diagnostic details"}</summary>
          <pre>{diagnostic}</pre>
          <QuietButton
            type="button"
            onClick={() => {
              setCopied(false);
              setFailed(false);
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(diagnostic))
                .then(
                  () => setCopied(true),
                  () => setFailed(true),
                );
            }}
          >
            {copied ? (zh ? "已复制" : "Copied") : zh ? "复制诊断信息" : "Copy diagnostics"}
          </QuietButton>
          {failed ? (
            <p role="status">
              {zh ? "请选中上方文本手动复制。" : "Select the text above to copy it manually."}
            </p>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}
