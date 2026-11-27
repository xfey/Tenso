import type { NoticeLocale } from "../communication-language/notice-locale.js";
import type { ChatFailureCode } from "./failures.js";

const messages = {
  en: {
    provider_request_too_large:
      "The model request exceeds the service’s size limit. Contact support to check this limit; sending the same content again may still fail.",
    provider_request_rejected:
      "The model service rejected this request. Contact support to check compatibility if this happens again.",
    provider_response_refused:
      "The model declined this request. Review the question and the model service’s usage requirements.",
    provider_service_unavailable: "The model service is temporarily unavailable. Try again later.",
    reference_authorization_required:
      "Ask the project owner to authorize document access using the group card, then send your question again.",
    chat_queue_full: "Tenso is busy answering other questions. Try again shortly.",
    chat_context_unavailable: "This question's conversation is no longer available.",
    host_restarted: "The Host restarted before this answer was saved. Send your question again.",
    provider_not_configured:
      "Ask the project owner to configure model access, then send your question again.",
    provider_auth_invalid: "Model access could not be verified. Ask the project owner to check it.",
    provider_quota_or_billing_required:
      "Model credit is unavailable. Ask the project owner to check the account.",
    provider_rate_limited:
      "The model service is busy. Wait a moment, then send your question again.",
    provider_network_error:
      "The model service could not be reached. Try again when the connection is available.",
    provider_model_unavailable:
      "The selected model is unavailable. Ask the project owner to check model access.",
    provider_timeout:
      "The model did not finish answering in time. You can send your question again.",
    provider_output_invalid:
      "The model’s answer could not be read completely. Send the original question again; you do not need to rewrite it.",
    provider_lifecycle_failed:
      "The model process could not close safely. Restart the Host before trying again.",
    chat_reply_persistence_failed:
      "The answer could not be saved. Check that the computer running this project is available; contact support if this persists.",
    internal_error:
      "Tenso could not finish this answer. Send your question again later; share the diagnostic ID with support if this persists.",
  },
  "zh-Hans": {
    provider_request_too_large:
      "发送给模型的内容超过了服务允许的大小。请联系支持检查该限制；重复发送相同内容可能仍会失败。",
    provider_request_rejected: "模型服务拒绝了这次请求。若再次出现，请联系支持检查兼容性。",
    provider_response_refused: "模型拒绝回答这次请求。请检查问题内容及模型服务的使用要求。",
    provider_service_unavailable: "模型服务暂时不可用，请稍后再试。",
    reference_authorization_required: "请项目负责人通过群内卡片授权文档访问，然后重新提问。",
    chat_queue_full: "Tenso 正在回答其他问题，请稍后再试。",
    chat_context_unavailable: "这条问题所在的对话已不可用。",
    host_restarted: "本机运行时在回答保存前重启了，请重新发送问题。",
    provider_not_configured: "请联系项目负责人配置模型接入，然后重新提问。",
    provider_auth_invalid: "无法验证模型接入，请联系项目负责人检查配置。",
    provider_quota_or_billing_required: "模型额度不可用，请联系项目负责人检查账号。",
    provider_rate_limited: "模型服务繁忙，请稍后重新发送问题。",
    provider_network_error: "无法连接模型服务，请在连接恢复后再试。",
    provider_model_unavailable: "当前模型不可用，请联系项目负责人检查模型接入。",
    provider_timeout: "这次回答超时了，你可以重新发送问题。",
    provider_output_invalid: "模型的回答未能完整整理。请重新发送原问题，无需修改问题内容。",
    provider_lifecycle_failed: "模型进程未能安全关闭，请重启运行项目的 Tenso App 后再试。",
    chat_reply_persistence_failed:
      "回答未能保存。请确认运行项目的电脑正常工作；若仍未恢复，请联系支持。",
    internal_error: "Tenso 未能完成这次回答，请稍后重新提问；若仍失败，请将诊断编号提供给支持。",
  },
  "zh-Hant": {
    provider_request_too_large:
      "傳送給模型的內容超過了服務允許的大小。請聯絡支援檢查此限制；重複傳送相同內容可能仍會失敗。",
    provider_request_rejected: "模型服務拒絕了這次請求。若再次出現，請聯絡支援檢查相容性。",
    provider_response_refused: "模型拒絕回答這次請求。請檢查問題內容及模型服務的使用要求。",
    provider_service_unavailable: "模型服務暫時無法使用，請稍後再試。",
    reference_authorization_required: "請專案負責人透過群組卡片授權文件存取，然後重新提問。",
    chat_queue_full: "Tenso 正在回答其他問題，請稍後再試。",
    chat_context_unavailable: "這個問題所在的對話已無法使用。",
    host_restarted: "本機執行環境在回答儲存前重新啟動了，請重新傳送問題。",
    provider_not_configured: "請聯絡專案負責人設定模型連線，然後重新提問。",
    provider_auth_invalid: "無法驗證模型連線，請聯絡專案負責人檢查設定。",
    provider_quota_or_billing_required: "模型額度無法使用，請聯絡專案負責人檢查帳號。",
    provider_rate_limited: "模型服務忙碌，請稍後重新傳送問題。",
    provider_network_error: "無法連線至模型服務，請在連線恢復後再試。",
    provider_model_unavailable: "目前的模型無法使用，請聯絡專案負責人檢查模型連線。",
    provider_timeout: "這次回答逾時了，你可以重新傳送問題。",
    provider_output_invalid: "模型的回答未能完整整理。請重新傳送原問題，無需修改問題內容。",
    provider_lifecycle_failed: "模型程序未能安全關閉，請重新啟動本機執行環境後再試。",
    chat_reply_persistence_failed:
      "回答未能儲存。請確認執行專案的電腦正常運作；若仍未恢復，請聯絡支援。",
    internal_error: "Tenso 未能完成這次回答，請稍後重新提問；若仍失敗，請將診斷編號提供給支援。",
  },
} satisfies Record<NoticeLocale, Record<ChatFailureCode, string>>;

export function chatFailureCopy(code: ChatFailureCode, locale: NoticeLocale): string {
  return messages[locale][code];
}
