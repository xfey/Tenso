import { failurePresentation, failureReason, type FailureLocale } from "./failure-presentation.js";

export type ActionFailureContext =
  | "request"
  | "login"
  | "create"
  | "connect"
  | "upload"
  | "preview"
  | "feedback"
  | "settings"
  | "account_read"
  | "credit_read"
  | "payment"
  | "update"
  | "quit";
export type ActionFailureFacts = {
  code?: string;
  status?: number;
  diagnosticId?: string;
  stage?: string;
  release?: string;
};

// Only controlled facts select product copy. No provider body, exception message or prompt parsing.
const groups = [
  [["account_profile_changed"], "Your profile changed elsewhere. Review the latest details and save again.", "资料已在其他设备更新，请检查最新内容后重新保存。"],
  [["avatar_image_invalid"], "Choose a JPG, PNG or WebP image.", "请选择 JPG、PNG 或 WebP 图片。"],
  [["avatar_upload_failed", "avatar_storage_unavailable"], "Your avatar could not be saved. Please try again.", "头像暂时无法保存，请稍后重试。"],
  [["credit_history_changed"], "Usage records changed. Refresh to load the latest history.", "消费记录已变化，请刷新后查看最新明细。"],
  [["credit_history_unavailable"], "Usage history is temporarily unavailable. Please try again later.", "消费记录暂时无法读取，请稍后重试。"],
  [
    ["invitation_email_mismatch"],
    "Sign in with the email address that received this invitation.",
    "请使用收到邀请邮件的邮箱登录。",
  ],
  [
    ["invitation_not_found"],
    "This invitation is no longer available. Refresh and try again.",
    "此邀请已不可用，请刷新后重试。",
  ],
  [
    ["invitation_member_removed"],
    "The owner must allow this person to rejoin before inviting them.",
    "请先由项目所有者允许该用户重新加入。",
  ],
  [
    ["invitation_link_needs_reset"],
    "This invitation is unavailable. Reopen the invitation window to try again.",
    "此邀请暂不可用，请重新打开邀请窗口后重试。",
  ],
  [
    ["invitation_email_unavailable", "invitation_unavailable"],
    "Invitations are temporarily unavailable. Try again later.",
    "邀请暂不可用，请稍后再试。",
  ],
  [
    ["invitation_rate_limited"],
    "Too many invitations. Try again later or share the invitation link.",
    "邀请较多，请稍后再试，或使用邀请链接。",
  ],
  [
    ["invitation_recently_sent"],
    "An invitation is already being sent. Wait a minute before resending.",
    "邀请正在发送，请稍等一分钟后再试。",
  ],
  [
    ["existing_server_unhealthy"],
    "The project could not finish starting. Check your connection, then reopen this project. Your files are still saved.",
    "项目未能完成启动。请检查网络后重新打开此项目，已有文件仍保存在本机。",
  ],
  [
    ["relay_unavailable"],
    "Tenso could not connect to the server after retrying. Check your network and reopen this project.",
    "重试后仍无法连接 Tenso 服务器。请检查网络后重新打开此项目。",
  ],
  [
    ["relay_registration_failed"],
    "The server could not confirm this project's connection. Reopen the existing project; if this continues, share the diagnostic details with support.",
    "服务器未能确认项目连接。请重新打开已有项目；若问题持续，请提供诊断信息联系支持。",
  ],
  [["payments_disabled"], "Top-ups are not available yet.", "充值暂未开放。"],
  [
    ["payment_busy"],
    "Payment requests are busy. Wait a minute and retry this order.",
    "付款请求较多，请稍等一分钟后重试此订单。",
  ],
  [
    ["payment_order_not_found"],
    "This order is unavailable for the signed-in account.",
    "当前登录账号无法查看这笔订单。",
  ],
  [
    ["payment_order_conflict"],
    "This order could not be matched. Refresh your top-up history before trying again.",
    "订单信息不一致，请先刷新充值记录。",
  ],
  [
    ["payment_amount_invalid"],
    "This top-up amount is no longer available. Refresh to choose another amount.",
    "此充值金额已不可用，请刷新后重新选择。",
  ],
  [
    ["payments_unavailable"],
    "Payment status is temporarily unavailable. If you paid, do not pay again; check your top-up history later.",
    "暂时无法查询付款状态。如已付款，请勿重复支付，稍后查看充值记录。",
  ],
  [
    ["provider_model_discovery_failed"],
    "Could not load models. Check the Base URL and API key, or enter a model name.",
    "无法获取模型列表。请检查接口地址和 API 密钥，也可以直接输入模型名称。",
  ],
  [
    ["project_member_removed"],
    "You were removed from this project. Ask the owner to allow you to rejoin.",
    "你已被移出此项目，请联系所有者允许你重新加入。",
  ],
  [
    ["project_member_left"],
    "You left this project. Accept a valid invitation to rejoin.",
    "你已退出此项目，可通过有效邀请重新加入。",
  ],
  [
    ["feishu_connection_disconnected"],
    "This project's Feishu connection has ended. Files and history are kept.",
    "此项目的飞书连接已结束，文件和历史记录已保留。",
  ],
  [
    ["feishu_membership_unavailable"],
    "Access could not be verified. Try again shortly.",
    "暂时无法确认访问权限，请稍后重试。",
  ],
  [
    ["feishu_conversation_membership_required"],
    "Join the Feishu group again to access this project.",
    "请先重新加入飞书群，再打开此项目。",
  ],
  [
    ["feishu_connection_check_failed"],
    "The connection result could not be confirmed. Refresh to check its current state.",
    "暂时无法确认连接结果，请刷新查看当前状态。",
  ],
  [
    ["feishu_connection_changed"],
    "This connection has changed. Reopen the project to continue.",
    "连接已变化，请重新打开项目。",
  ],
  [
    ["host_collaboration_unsupported"],
    "Update Tenso on the host computer to manage this connection.",
    "请先更新项目所在电脑上的 Tenso。",
  ],
  [
    ["collaboration_paused"],
    "New work is paused while the Feishu connection is unavailable.",
    "飞书连接不可用，后续工作已暂停。",
  ],
  [
    ["project_access_changed"],
    "Project access changed. Refresh before trying again.",
    "项目访问权限已变化，请刷新后重试。",
  ],
  [
    ["project_owner_required"],
    "Only the project owner can make this change.",
    "只有项目所有者可以进行此操作。",
  ],
  [
    ["project_must_be_stopped"],
    "Stop this project before changing its local settings.",
    "请先停止项目，再修改本机设置。",
  ],
  [
    ["model_access_busy"],
    "Wait for this project's work to finish, then change model access.",
    "请等待此项目的工作结束后，再切换模型接入。",
  ],
  [
    ["model_access_changed"],
    "Model access has changed. Refresh the project before trying again.",
    "模型接入已变化，请刷新项目后再试。",
  ],
  [
    ["project_folder_mismatch"],
    "Choose the original folder for this project.",
    "请选择此项目的原文件夹。",
  ],
  [
    ["project_folder_still_present"],
    "The original folder is still present. Keep using it, or move it before locating it again.",
    "原文件夹仍然存在，请继续使用，或移动后再重新定位。",
  ],
  [
    ["skill_state_changed"],
    "The skill changed. Refresh it before trying again.",
    "技能已发生变化，请刷新后重试。",
  ],
  [
    ["skill_locally_modified"],
    "This skill has local changes. Keep a copy before replacing it.",
    "此技能有本地修改，请保留副本后再替换。",
  ],
  [
    ["skill_catalog_changed"],
    "Update Tenso on this computer to install this skill version.",
    "请先更新这台电脑上的 Tenso，再安装此技能版本。",
  ],
  [
    ["project_folder_input_invalid"],
    "Check the project name and folder location before continuing.",
    "请先检查项目名称和文件夹位置，再继续。",
  ],
  [
    ["upload_empty"],
    "This file is empty. Choose a file with content.",
    "此文件为空，请选择有内容的文件。",
  ],
  [
    ["upload_hash_unavailable"],
    "This browser cannot verify the file. Open Tenso in an up-to-date browser and upload it there.",
    "此浏览器无法校验文件，请使用新版浏览器打开 Tenso 后上传。",
  ],
  [
    ["desktop_update_required"],
    "Update Tenso on this computer before creating a project.",
    "请先更新这台电脑上的 Tenso，再创建项目。",
  ],
  [
    ["project_display_name_invalid"],
    "Enter a project name with 1–80 characters.",
    "请输入 1–80 个字符的项目名称。",
  ],
  [
    ["project_description_invalid"],
    "Keep the project description within 160 characters.",
    "项目描述不能超过 160 个字符。",
  ],
  [
    ["project_folder_unavailable", "project_folder_changed"],
    "The project folder could not be prepared or has moved. Check its location and permissions before continuing.",
    "项目文件夹未能准备就绪或已移动，请先检查位置和访问权限。",
  ],
  [
    ["project_folder_request_changed"],
    "The project name or location changed. Review the current form before starting a new creation request.",
    "项目名称或位置已变化，请确认当前表单后开始新的创建请求。",
  ],
  [
    ["provider_configuration_required", "provider_base_url_invalid"],
    "Check the model service URL, key and model name in AI provider settings.",
    "请在模型服务设置中检查服务地址、密钥和模型名称。",
  ],
  [
    ["login_code_delivery_failed", "login_challenge_unavailable"],
    "The sign-in email could not be sent. Wait a moment and request a new code.",
    "登录邮件未能发送，请稍后重新获取验证码。",
  ],
  [
    ["login_attempts_exhausted"],
    "Too many code attempts. Request a new sign-in code.",
    "验证码尝试次数过多，请获取新的验证码。",
  ],
  [
    [
      "login_code_invalid",
      "login_code_expired",
      "login_code_consumed",
      "challenge_unavailable",
      "email_code_invalid",
      "invalid_code",
    ],
    "This sign-in code is invalid or has expired. Request a new code.",
    "验证码无效或已过期，请重新获取验证码。",
  ],
  [["email_invalid", "invalid_email"], "Enter a valid email address.", "请输入有效的邮箱地址。"],
  [
    [
      "account_required",
      "account_session_required",
      "unauthorized",
      "relay_session_invalid",
      "login_required",
      "session_required",
    ],
    "Your sign-in has expired. Sign in again to continue.",
    "登录状态已失效，请重新登录后继续。",
  ],
  [
    ["console_setup_access_invalid"],
    "The local connection needs to be renewed. Reconnect this computer and try again.",
    "本机连接需要更新，请重新连接这台电脑后再试。",
  ],
  [
    ["fresh_authentication_required"],
    "This action is unavailable right now. Try again later or contact support.",
    "暂时无法完成此操作，请稍后重试或联系支持。",
  ],
  [
    ["managed_trial_not_enabled"],
    "This account has no Tenso credit yet. Top up or use your own model endpoint, then try again.",
    "此账号尚无 Tenso 额度，请充值或使用自己的模型接入点，再重试。",
  ],
  [
    ["managed_balance_exhausted"],
    "Tenso credit has run out. Top up or use your own model endpoint, then try again.",
    "Tenso 额度已用完，请充值或使用自己的模型接入点，再重试。",
  ],
  [
    ["account_access_denied", "account_authority_inactive"],
    "This account does not currently have access. Contact support to check its status.",
    "当前账号尚未获得访问权限，请联系支持确认账号状态。",
  ],
  [
    ["project_owner_required", "reference_owner_required", "document_owner_required"],
    "Only the project owner can make this change. Ask them to continue.",
    "只有项目负责人可以进行此更改，请联系负责人操作。",
  ],
  [
    ["membership_required", "not_a_member", "project_membership_required"],
    "Join this project using its invitation before opening it.",
    "请先通过项目邀请加入，再打开工作区。",
  ],
  [
    ["join_token_invalid", "join_token_expired", "invitation_expired", "invite_invalid_or_expired"],
    "This invitation is unavailable. Ask the project owner for a new invitation.",
    "这份邀请已不可用，请向项目负责人获取新邀请。",
  ],
  [
    [
      "host_offline",
      "host_unavailable",
      "reference_host_offline",
      "tunnel_unavailable",
      "host_connection_unavailable",
    ],
    "The computer running this project is offline. Open Tenso on that computer, then refresh this page.",
    "运行项目的电脑已离线，请在那台电脑打开 Tenso，再刷新此页面。",
  ],
  [
    [
      "console_bridge_unavailable",
      "console_bridge_expired",
      "console_transport_unavailable",
      "console_session_expired",
      "origin_rejected",
      "host_rejected",
    ],
    "Reconnect this computer from Projects. Your existing projects are still available.",
    "请从项目入口重新连接这台电脑，再查看已有项目。",
  ],
  [
    ["project_not_found", "not_found"],
    "This item is no longer available. Refresh the list and choose an existing item.",
    "此内容已不可用，请刷新列表后选择现有内容。",
  ],
  [
    [
      "workspace_root_unavailable",
      "project_folder_invalid",
      "managed_workspace_unavailable",
      "directory_not_writable",
      "workspace_not_writable",
      "permission_denied",
      "EACCES",
      "EPERM",
    ],
    "Tenso cannot access the project folder. Choose an accessible folder or check its permissions in Finder.",
    "Tenso 无法访问项目文件夹，请选择可访问的位置，或在访达中检查文件夹权限。",
  ],
  [
    ["disk_full", "ENOSPC"],
    "There is not enough disk space. Free some space on the project computer, then check the project status.",
    "磁盘空间不足，请先清理运行项目的电脑，再检查项目状态。",
  ],
  [
    [
      "managed_workspace_identity_changed",
      "managed_project_binding_conflict",
      "managed_existing_project_mismatch",
    ],
    "This folder now belongs to a different project. Return to Projects and open the correct project.",
    "这个文件夹对应的项目已变化，请返回项目列表，打开正确的项目。",
  ],
  [
    ["project_already_exists", "managed_existing_project_requires_opt_in"],
    "This project already exists. Resume it from Projects instead of creating it again.",
    "项目已经存在，请从项目列表继续打开，无需重新创建。",
  ],
  [
    ["managed_preparation_expired", "managed_creation_not_prepared"],
    "This setup request has expired. Return to Projects and check whether the project was created before starting again.",
    "本次设置请求已过期，请先返回项目列表确认项目是否已创建，再开始新的设置。",
  ],
  [
    [
      "managed_validation_unknown",
      "managed_credential_delivery_unconfirmed",
      "managed_revocation_unconfirmed",
    ],
    "The result has not been confirmed. Refresh the existing request before trying again; it has not been repeated automatically.",
    "暂时无法确认结果，请先刷新原请求状态。系统没有自动重复操作。",
  ],
  [
    ["managed_validation_failed", "managed_creation_not_validated", "provider_validation_failed"],
    "Model access could not be verified. Check this project's model access before starting a new validation.",
    "模型访问验证未通过，请先检查项目的模型接入，再开始新的验证。",
  ],
  [
    [
      "managed_project_must_be_stopped",
      "project_busy",
      "host_busy",
      "console_busy",
      "package_update_blocked",
    ],
    "This project is still working. Wait for it to finish before making this change.",
    "项目仍在工作中，请等待工作结束后再进行此更改。",
  ],
  [
    [
      "host_delegation_already_active",
      "authority_target_not_found",
      "managed_reauthorization_conflict",
    ],
    "Project access has changed. Refresh Project access in settings before continuing.",
    "项目授权状态已变化，请先在设置中刷新项目授权，再继续操作。",
  ],
  [
    ["host_delegation_revocation_pending"],
    "Access has been disabled and the model service is still confirming it. Refresh its status shortly.",
    "访问权限已停用，模型服务仍在确认，请稍后刷新状态。",
  ],
  [
    ["upload_storage_unavailable", "reference_storage_unavailable"],
    "File storage is temporarily unavailable. Keep the original file and try uploading after the service recovers.",
    "文件存储服务暂时不可用，请保留原文件，待服务恢复后再上传。",
  ],
  [
    ["payload_too_large", "file_too_large", "reference_content_too_large", "upload_too_large"],
    "This file exceeds the upload limit. Choose a smaller file.",
    "文件超过上传大小限制，请选择较小的文件。",
  ],
  [
    [
      "unsupported_media_type",
      "reference_type_unsupported",
      "reference_image_type_unsupported",
      "file_type_unsupported",
    ],
    "This file type is not supported. Choose one of the supported formats.",
    "暂不支持这种文件类型，请选择支持的格式。",
  ],
  [
    [
      "reference_source_limit_reached",
      "reference_submission_limit_reached",
      "external_reference_batch_capacity",
    ],
    "This project has reached its reference limit. Remove an unused reference before adding another.",
    "项目资料数量已达上限，请先移除不再使用的资料。",
  ],
  [
    ["reference_transfer_expired", "reference_submission_expired", "upload_expired"],
    "This upload expired. Check the file list before uploading the original file again.",
    "本次上传已过期，请先检查文件列表，再重新上传原文件。",
  ],
  [
    [
      "reference_content_mismatch",
      "managed_reference_content_mismatch",
      "reference_transfer_invalid",
      "reference_attachment_rejected",
    ],
    "The uploaded file could not be verified. Keep the original and upload it again after checking the file list.",
    "未能验证上传的文件，请保留原文件，检查文件列表后重新上传。",
  ],
  [
    [
      "reference_authorization_required",
      "document_authorization_required",
      "document_wiki_authorization_required",
      "feishu_user_authorization_required",
      "feishu_user_token_scope_missing",
      "feishu_user_wiki_scope_missing",
      "feishu_user_drive_scope_missing",
    ],
    "The project owner needs to authorize Feishu document access, then try again.",
    "请项目负责人授权飞书文档访问，然后重试。",
  ],
  [
    [
      "reference_drive_forbidden",
      "document_forbidden",
      "document_wiki_access_denied",
      "feishu_docx_access_denied",
    ],
    "Ask the document owner to grant access to the project owner's Feishu account, then try again.",
    "请文档所有者向项目负责人的飞书账号开放访问权限，然后重试。",
  ],
  [
    ["feishu_permission_missing", "feishu_message_read_permission_missing"],
    "The Tenso Feishu app is missing a required permission. Contact support to update its configuration.",
    "Tenso 飞书应用缺少必要权限，请联系支持更新配置。",
  ],
  [
    ["reference_authorization_delivery_failed"],
    "The document access card could not be delivered. Contact support to restore the access request.",
    "文档授权卡片未能送达，请联系支持恢复授权入口。",
  ],
  [
    [
      "reference_source_not_found",
      "reference_drive_not_found",
      "reference_authorization_not_found",
      "document_source_not_found",
    ],
    "This document or access request is no longer available. Check the source and request access again if needed.",
    "此文档或授权请求已不可用，请检查来源，必要时重新申请访问。",
  ],
  [
    ["reference_summary_failed"],
    "The file was received, but its summary could not be prepared. Check the reference status before submitting more work.",
    "文件已收到，但摘要未能生成。请先检查资料状态，再提交后续工作。",
  ],
  [
    ["reference_reader_busy", "reference_drive_rate_limited"],
    "The document service is busy. Wait a moment, then refresh its status.",
    "文档服务繁忙，请稍后刷新状态。",
  ],
  [
    [
      "reference_read_unavailable",
      "document_wiki_unavailable",
      "reference_drive_unavailable",
      "feishu_docx_temporarily_unavailable",
      "feishu_docx_transport_failed",
      "feishu_user_credential_unavailable",
      "feishu_user_token_refresh_unavailable",
      "feishu_user_token_response_invalid",
    ],
    "Document access is temporarily unavailable. Try again later; contact support if it persists.",
    "暂时无法读取文档，请稍后重试；若持续失败，请联系支持。",
  ],
  [
    [
      "invalid_skill_name",
      "skill_package_invalid",
      "skill_download_integrity",
      "built_in_skill_invalid",
    ],
    "This skill package could not be verified. Try a fresh copy or install it from the Tenso library.",
    "未能验证这个技能包，请更换文件，或从 Tenso 资料库重新安装。",
  ],
  [
    ["skill_download_unavailable"],
    "The skill download is temporarily unavailable. Your installed skills have not been changed.",
    "技能暂时无法下载，已安装的技能不受影响。",
  ],
  [
    ["skill_already_installed"],
    "This skill is already installed. Open it from Installed skills.",
    "此技能已经安装，可从已安装技能中打开。",
  ],
  [
    ["skill_not_found", "built_in_skill_not_found"],
    "This skill is no longer available. Refresh the library.",
    "此技能已不可用，请刷新资料库。",
  ],
  [
    ["connector_state_unavailable", "connector_unavailable"],
    "Connector settings could not be read. Refresh the project before changing them.",
    "未能读取连接器设置，请刷新项目后再修改。",
  ],
  [
    ["artifact_preview_process_stopped"],
    "The preview process stopped. Check the latest task result before reopening the preview; the task result is unchanged.",
    "预览进程已停止。请先查看最新任务结果，再重新打开预览；任务结果保持不变。",
  ],
  [
    ["artifact_preview_ready_timeout"],
    "The preview did not start in time. Check the latest task result and share the diagnostics if this continues; the task result is unchanged.",
    "预览未能及时启动。请查看最新任务结果；若问题持续，可提供诊断信息联系支持。任务结果保持不变。",
  ],
  [
    ["artifact_preview_not_ready", "artifact_preview_unavailable"],
    "The preview is not ready yet. Check task progress and refresh the preview. This does not mean the task failed.",
    "预览尚未就绪，请查看任务进度并刷新预览。这不代表任务执行失败。",
  ],
  [
    [
      "artifact_preview_start_failed",
      "artifact_preview_script_missing",
      "artifact_manifest_invalid",
      "artifact_static_entry_invalid",
      "artifact_preview_entry_invalid",
    ],
    "The generated preview could not start. Check the latest task result and share the diagnostics if it persists.",
    "生成的预览未能启动，请查看最新任务结果；若问题持续，可提供诊断信息联系支持。",
  ],
  [
    ["preview_session_expired", "artifact_preview_session_expired", "artifact_session_invalid"],
    "This preview session expired. Refresh the preview to open the existing result again.",
    "预览会话已过期，请刷新预览，重新打开已有成果。",
  ],
  [
    [
      "artifact_generation_changed",
      "feedback_generation_changed",
      "artifact_feedback_stale",
      "artifact_inspector_changed",
    ],
    "The page changed after you selected it. Open the latest preview and select the area again; your comment can still be edited.",
    "页面在选取后发生了变化，请打开最新预览重新选取；仍可继续编辑评论。",
  ],
  [
    ["artifact_inspector_unavailable"],
    "The page cannot be selected right now. Exit comment mode and reopen it after the preview is ready.",
    "暂时无法选取页面，请退出评论模式，等待预览就绪后重新打开。",
  ],
  [
    ["package_update_failed", "host_restore_failed"],
    "The update or project restart did not finish. Check the installed version and project list before trying again.",
    "更新或项目恢复未完成，请先检查已安装版本和项目列表，再继续操作。",
  ],
  [
    ["desktop_action_unavailable", "desktop_settings_unavailable"],
    "This app action is unavailable. Reopen Tenso and try again after checking project status.",
    "此应用操作暂不可用，请先检查项目状态，再重新打开 Tenso。",
  ],
  [
    ["command_replay_mismatch", "conflict", "revision_conflict", "stale_revision"],
    "The project changed while this request was being prepared. Refresh the latest state before making the change again.",
    "准备请求时项目状态已变化，请先刷新最新状态，再进行更改。",
  ],
] as const;

export function isKnownActionFailureCode(code: string | undefined): code is string {
  return (
    code !== undefined &&
    (groups.some(([codes]) => (codes as readonly string[]).includes(code)) ||
      failureReason(code) !== "internal_error")
  );
}

export function actionFailurePresentation(
  facts: ActionFailureFacts,
  locale: FailureLocale = "en",
  context: ActionFailureContext = "request",
): string {
  const zh = locale === "zh-Hans";
  const entry = groups.find(([codes]) => (codes as readonly string[]).includes(facts.code ?? ""));
  if (entry) return entry[zh ? 2 : 1];
  if (facts.code?.startsWith("provider_") && failureReason(facts.code) !== "internal_error") {
    const failure = failurePresentation({ code: facts.code, locale, context: "submission" });
    return `${failure.description} ${failure.guidance}`;
  }
  if (facts.status === 401)
    return zh
      ? "登录状态已失效，请重新登录后继续。"
      : "Your sign-in has expired. Sign in again to continue.";
  if (facts.status === 403)
    return zh
      ? "当前账号无法执行此操作，请联系项目负责人确认权限。"
      : "This account cannot perform this action. Ask the project owner to check access.";
  if (facts.status === 413)
    return actionFailurePresentation({ code: "payload_too_large" }, locale, context);
  if (facts.status === 429)
    return zh
      ? "请求过于频繁，请稍后再试。"
      : "Too many requests. Wait a moment before trying again.";
  if (context === "credit_read")
    return zh
      ? "暂时无法读取余额，请稍后刷新。当前余额未知，不表示余额为零。"
      : "Credit could not be loaded. Refresh in a moment; the balance is unknown, not zero.";
  if (context === "payment")
    return zh
      ? "暂时无法确认付款状态。如已付款，请勿重复支付，稍后刷新充值记录。"
      : "Payment status could not be confirmed. If you paid, do not pay again; refresh your top-up history later.";
  if (context === "account_read")
    return zh
      ? "暂时无法读取账号信息，请稍后刷新。"
      : "Account information could not be loaded. Refresh in a moment.";
  if (facts.code === "request_aborted")
    return zh
      ? "已停止等待响应，但操作可能已经接收。请先检查当前状态。"
      : "Waiting for the response stopped, but the operation may have been accepted. Check the current state first.";
  if (context === "preview")
    return zh
      ? "暂时无法加载预览，请刷新查看。已有任务结果不受此提示影响。"
      : "The preview could not be loaded. Refresh to check it; the existing task result is unchanged.";
  if (context === "login")
    return zh
      ? "暂时无法完成登录，请检查网络后重试。已收到的有效验证码仍可使用。"
      : "Sign-in could not be completed. Check your connection and try again; an existing valid code can still be used.";
  if ([400, 404, 409, 422].includes(facts.status ?? 0))
    return zh
      ? "提交内容或项目状态已变化，请刷新并检查当前内容后继续。"
      : "The submitted content or project state has changed. Refresh and review it before continuing.";
  const message =
    context === "upload"
      ? [
          "Upload completion is not confirmed. Check the file list before uploading again.",
          "暂未确认上传是否完成，请先检查文件列表，避免重复上传。",
        ]
      : context === "create"
        ? [
            "Project creation is not confirmed. Check Projects before creating it again.",
            "暂未确认项目是否创建成功，请先检查项目列表，避免重复创建。",
          ]
        : [
            "The result has not been confirmed. Check the current state before repeating the action.",
            "暂时无法确认操作结果，请先检查当前状态，避免重复操作。",
          ];
  return message[zh ? 1 : 0]!;
}
