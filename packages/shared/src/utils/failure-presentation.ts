import type { RuntimeFailure } from "../schemas/api/operation-status.js";

export type FailureLocale = "en" | "zh-Hans";
export type FailureContext = "run" | "submission" | "chat";
export type FailureAccess = "managed" | "byok" | "unknown";

// Static, safe product copy. Never feed translated text back into model prompts.
const reasons = {
  provider_not_configured: ["Model access is not set up.", "尚未设置模型接入。"],
  provider_auth_invalid: ["Model access could not be verified.", "模型访问授权已失效或被拒绝。"],
  provider_quota_or_billing_required: [
    "The model service declined this request because credit is unavailable.",
    "模型服务因额度不可用拒绝了这次请求。",
  ],
  provider_rate_limited: [
    "The model service is busy and could not accept this request.",
    "模型服务繁忙，暂时无法接受这次请求。",
  ],
  provider_service_unavailable: [
    "The model service is temporarily unavailable.",
    "模型服务暂时不可用。",
  ],
  provider_network_error: [
    "Tenso could not connect to the model service.",
    "Tenso 未能连接模型服务。",
  ],
  provider_model_unavailable: [
    "The selected model is currently unavailable.",
    "当前模型暂时不可用。",
  ],
  provider_timeout: [
    "The model did not finish this step in time.",
    "模型未能在规定时间内完成这一步。",
  ],
  provider_output_invalid: [
    "The model’s response could not be read as a complete result.",
    "模型的回答未能整理成完整结果。",
  ],
  provider_response_refused: ["The model declined this request.", "模型拒绝回答这次请求。"],
  provider_request_rejected: [
    "The model service rejected a request before this step could finish.",
    "模型服务拒绝了请求，这一步未能完成。",
  ],
  provider_request_too_large: [
    "The content sent to the model exceeded the service’s request size limit.",
    "发送给模型的内容超过了服务允许的请求大小。",
  ],
  provider_lifecycle_failed: ["The AI process did not stop cleanly.", "AI 进程未能正常停止。"],
  provider_session_unavailable: [
    "The previous AI session could not be restored.",
    "未能恢复此前的 AI 会话。",
  ],
  provider_turn_unknown: [
    "Tenso could not confirm how the last model request ended.",
    "Tenso 无法确认上一次模型请求的最终结果。",
  ],
  provider_turn_timeout: [
    "This model step exceeded the execution time limit before a complete result could be confirmed.",
    "本次模型执行超时，尚未确认完整结果。",
  ],
  provider_protocol_error: [
    "Communication with the AI process was interrupted.",
    "与 AI 进程的通信中断了。",
  ],
  provider_schema_invalid: [
    "Tenso could not send a valid result format to the model service.",
    "Tenso 与模型服务的结果格式不兼容。",
  ],
  reference_authorization_required: [
    "Access to a document is required to continue.",
    "需要文档访问授权才能继续。",
  ],
  chat_queue_full: [
    "Tenso is answering too many questions at once.",
    "Tenso 正在处理其他问题，回答队列已满。",
  ],
  chat_context_unavailable: [
    "This question’s conversation is no longer available.",
    "这条问题所在的对话已不可用。",
  ],
  host_restarted: [
    "Tenso restarted before the result could be confirmed.",
    "Tenso 在确认结果之前重启了。",
  ],
  chat_reply_persistence_failed: ["The answer could not be saved.", "回答未能保存。"],
  host_closing: ["This computer is stopping its projects.", "这台电脑正在停止项目。"],
  workspace_conflict: [
    "The project files are in a state Tenso could not safely continue from.",
    "项目文件的当前状态阻止了继续执行。",
  ],
  workspace_unavailable: ["Tenso could not access the project files.", "Tenso 无法访问项目文件。"],
  checks_failed: ["The project did not pass its checks.", "项目未通过检查。"],
  artifact_validation_failed: [
    "The generated page could not be opened during validation.",
    "检查生成结果时，页面未能正常打开。",
  ],
  checkpoint_failed: [
    "Tenso could not save a completed version of the project.",
    "Tenso 未能保存项目的完成版本。",
  ],
  no_candidate_changes: [
    "The model finished without producing the required project changes.",
    "模型结束了执行，但没有产生所需的项目修改。",
  ],
  internal_error: [
    "Tenso could not complete this step. The cause has not been confirmed.",
    "Tenso 未能完成这一步，目前尚不能确定原因。",
  ],
} as const;

export type FailureReason = keyof typeof reasons;

const aliases: Record<string, FailureReason> = {
  auth_failed: "provider_auth_invalid",
  host_delegation_revoked: "provider_auth_invalid",
  authority_invalid: "provider_auth_invalid",
  gateway_rate_limited: "provider_rate_limited",
  control_queue_full: "provider_rate_limited",
  turn_timeout: "provider_timeout",
  provider_invalid_response: "provider_output_invalid",
  output_parse_failed: "provider_output_invalid",
  output_validation_failed: "provider_output_invalid",
  process_lifecycle_failed: "provider_lifecycle_failed",
  process_tree_not_terminated: "provider_lifecycle_failed",
  session_unavailable: "provider_session_unavailable",
  turn_state_unknown: "provider_turn_unknown",
  app_server_protocol_error: "provider_protocol_error",
  thread_start_failed: "provider_protocol_error",
  output_schema_invalid: "provider_schema_invalid",
  admission_unavailable: "host_closing",
  admission_closed: "host_closing",
  workspace_ops_conflict: "workspace_conflict",
  accepted_checkpoint_recovery_conflict: "checkpoint_failed",
  mainline_not_promotable: "workspace_conflict",
};

export function failureReason(code: string | undefined): FailureReason {
  if (!code) return "internal_error";
  if (Object.hasOwn(reasons, code)) return code as FailureReason;
  const normalized = code.startsWith("codex_app_server_") ? code.slice(17) : code;
  if (Object.hasOwn(reasons, normalized)) return normalized as FailureReason;
  if (Object.hasOwn(aliases, normalized)) return aliases[normalized]!;
  if (normalized.startsWith("workspace_ops_")) return "workspace_unavailable";
  if (normalized.startsWith("artifact_")) return "artifact_validation_failed";
  return "internal_error";
}

export function resolveFailureLocale(
  preference: string | undefined,
  languages: readonly string[] = [],
): FailureLocale {
  if (preference === "en" || preference === "zh-Hans") return preference;
  return languages[0]?.toLowerCase().startsWith("zh") ? "zh-Hans" : "en";
}

export function failurePresentation(input: {
  code?: string | undefined;
  phase?: RuntimeFailure["phase"] | undefined;
  context?: FailureContext;
  locale?: FailureLocale;
  access?: FailureAccess | undefined;
  canManage?: boolean | undefined;
  retryAvailable?: boolean | undefined;
}) {
  const zh = input.locale === "zh-Hans";
  const text = (en: string, cn: string) => (zh ? cn : en);
  const context = input.context ?? "run";
  const reason = failureReason(input.code);
  const phase = input.phase ?? "unknown";
  const phaseLabels = {
    preparing: ["Preparing the project", "准备项目"],
    executing: ["Making changes", "执行修改"],
    finalizing: ["Preparing the result", "整理结果"],
    validating: ["Checking the result", "检查结果"],
    saving: ["Saving the completed version", "保存完成版本"],
    recovering: ["Recovering the task", "恢复任务"],
    unknown: ["", ""],
  } as const;
  let guidance = text(
    "If this keeps happening, share the diagnostic details with support.",
    "如果问题持续，请复制诊断信息联系支持。",
  );
  if (
    [
      "provider_auth_invalid",
      "provider_not_configured",
      "provider_model_unavailable",
      "provider_quota_or_billing_required",
    ].includes(reason)
  ) {
    guidance =
      input.access === "managed"
        ? reason === "provider_quota_or_billing_required"
          ? text(
              "Check Tenso credit. If credit remains available, contact support about the model service.",
              "请查看 Tenso credit；若仍有余额，请联系支持检查模型服务。",
            )
          : text(
              "Check this project’s Tenso credit access. Contact support if access is enabled.",
              "请查看项目的 Tenso credit 授权；若已启用，请联系支持。",
            )
        : input.access === "byok"
          ? text(
              "Check this project’s AI provider settings and the provider account.",
              "请检查项目的 AI provider 设置及对应服务商账号。",
            )
          : text(
              "Check this project’s model access; the error alone does not identify which account needs attention.",
              "请查看项目的模型接入状态；仅凭此错误还不能确定是哪个账号的问题。",
            );
    if (input.canManage === false)
      guidance = text(
        "Ask the project owner to check model access and credit.",
        "请项目负责人检查模型接入和额度。",
      );
  } else if (
    [
      "provider_service_unavailable",
      "provider_rate_limited",
      "provider_network_error",
      "provider_timeout",
      "chat_queue_full",
    ].includes(reason)
  ) {
    guidance =
      context === "submission"
        ? text(
            "Wait a moment, then use Run again. Your request is still available.",
            "请稍后再点击 Run，原需求仍保留。",
          )
        : input.retryAvailable
          ? text(
              "Wait a moment, then use Retry to continue from the existing project.",
              "请稍后点击重试，从当前项目继续处理。",
            )
          : text(
              "Wait for the service or connection to recover, then check the latest task status.",
              "请等待服务或连接恢复，再查看最新任务状态。",
            );
  } else if (reason === "provider_lifecycle_failed" || reason === "provider_session_unavailable") {
    guidance = text(
      "Open project settings to check this computer’s project status before continuing.",
      "请在项目设置中检查本机项目状态，再继续操作。",
    );
  } else if (reason === "provider_turn_timeout") {
    guidance = text(
      "Review the generated files before starting more work. This request has not been automatically repeated.",
      "请先检查已生成的文件，再开始后续工作。系统没有自动重复这次请求。",
    );
  } else if (reason === "provider_turn_unknown" || reason === "host_restarted") {
    guidance = text(
      "Check the latest task result before starting more work. This request has not been automatically repeated.",
      "请先查看最新任务结果，再开始后续工作。系统没有自动重复这次请求。",
    );
  } else if (reason === "reference_authorization_required") {
    guidance = text(
      "Use the document access card in Feishu, then return to the original request.",
      "请通过飞书中的文档授权卡片完成授权，再返回原请求。",
    );
  } else if (reason === "host_closing") {
    guidance = text("Wait until the project is available again.", "请等待项目重新就绪。");
  } else if (reason === "provider_response_refused") {
    guidance = text(
      "Review the request and the model service’s usage requirements before trying again.",
      "请检查请求内容及模型服务的使用要求，再尝试提交。",
    );
  } else if (reason === "provider_request_too_large") {
    guidance = text(
      "Contact support to check this limit. Retrying the same content may still fail until the limit is adjusted.",
      "请联系支持检查该限制。限制调整前，重复发送相同内容可能仍会失败。",
    );
  } else if (reason === "provider_request_rejected") {
    guidance = input.retryAvailable
      ? text(
          "Review the existing result, then use Retry to continue. Contact support if this happens again.",
          "请先查看已有结果，再点击重试继续；若再次出现，请联系支持。",
        )
      : text(
          "Contact support to check compatibility with the model service.",
          "请联系支持检查模型服务兼容性。",
        );
  } else if (reason === "provider_output_invalid" && context === "submission") {
    guidance = text(
      "Use Run to prepare tasks again. You do not need to rewrite your request because of this format error.",
      "可点击 Run 重新准备任务，无需因这次格式错误修改需求。",
    );
  } else if (input.retryAvailable) {
    guidance = text(
      "Use Retry below to continue this task from the existing project.",
      "可使用下方的重试按钮，从现有项目继续处理这项任务。",
    );
  }
  if (
    context === "chat" &&
    [
      "provider_output_invalid",
      "provider_timeout",
      "provider_network_error",
      "provider_rate_limited",
      "chat_queue_full",
    ].includes(reason)
  ) {
    guidance = text(
      "You can send the original question again when the service is available.",
      "服务恢复后，可以重新发送原问题。",
    );
  }
  return {
    reason,
    title:
      context === "submission"
        ? text("Tasks could not be prepared", "任务准备未完成")
        : context === "chat"
          ? text("Answer not completed", "回答未完成")
          : text("Task not completed", "任务未完成"),
    description:
      reason === "provider_output_invalid" &&
      context === "run" &&
      (phase === "finalizing" || phase === "recovering")
        ? text(
            "Tenso could not finish preparing the task’s result report.",
            "Tenso 未能完成本次任务的结果整理。",
          )
        : reasons[reason][zh ? 1 : 0],
    phase: phaseLabels[phase][zh ? 1 : 0],
    impact:
      context === "submission"
        ? text("This submission did not start a task run.", "本次提交尚未开始执行任务。")
        : context === "chat"
          ? ""
          : text(
              "Project files may already contain changes. No automatic rollback was performed.",
              "项目文件中可能已包含本次修改，系统没有自动回退。",
            ),
    guidance,
  };
}
