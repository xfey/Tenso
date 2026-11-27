import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  createApprovalRequestId,
  createActivityRef,
  createIdempotencyKey,
  createMessageId,
  createRecoverySummaryId,
  createRelayProjectRef,
  createRelayUploadRef,
  createRunResultId,
  createTaskId,
  createTaskModuleId,
  createWorkflowInvocationRef,
} from "../../ids/index.js";
import {
  ApiErrorResponseSchema,
  ActiveApprovalProjectionSchema,
  ApprovalChangedEventPayloadSchema,
  ArtifactManifestSchema,
  CommandDispositionBaseSchema,
  ContextSyncResponseSchema,
  DecideApprovalResponseSchema,
  DeleteSkillResponseSchema,
  ExecutionStatusProjectionSchema,
  ConsumeFeishuBrowserHandoffBodySchema,
  FEISHU_DOCX_READWRITE_USER_SCOPE,
  FEISHU_DOCX_REQUIRED_USER_SCOPE,
  FeishuDocumentAuthorizationBootstrapResponseSchema,
  FeishuDocumentAuthorizationExchangeBodySchema,
  FeishuDocumentAuthorizationProjectionSchema,
  FeishuBrowserHandoffResponseSchema,
  FeishuPlatformSessionBootstrapBodySchema,
  FeishuPlatformSessionBootstrapResponseSchema,
  FeishuPlatformSessionExchangeBodySchema,
  FeishuPlatformSessionProjectionSchema,
  GetArtifactsResponseSchema,
  GetSkillResponseSchema,
  GetSkillsResponseSchema,
  GetProjectDocsResponseSchema,
  GetReferenceFilesResponseSchema,
  GetRecoverySummariesResponseSchema,
  GetRecoverySummaryResponseSchema,
  GetViewerAssetRequestSchema,
  GetViewerFileResponseSchema,
  GetViewerTreeResponseSchema,
  InitializeProjectDocsResponseSchema,
  ImportSkillZipBodySchema,
  ImportSkillZipResponseSchema,
  IssueArtifactPreviewSessionBodySchema,
  IssueArtifactPreviewSessionResponseSchema,
  MarkReadResponseSchema,
  MessageProjectionSchema,
  ProjectTimelineResponseSchema,
  ProviderUsageProjectionSchema,
  GetProviderModelsResponseSchema,
  UpdateProviderDefaultModelBodySchema,
  UpdateProviderDefaultModelResponseSchema,
  QueryInvalidationHintSchema,
  ReadStateSummaryProjectionSchema,
  RefreshReferenceSummariesResponseSchema,
  RunSchedulerNowResponseSchema,
  ScratchpadProjectionSchema,
  GetMessagesRequestSchema,
  SendMainChatMessageResponseSchema,
  StartRelayUploadBodySchema,
  StartRelayUploadResponseSchema,
  UploadReferenceFileBodySchema,
  WorklistProjectionSchema,
  commandEnvelopeSchema,
  commandResponseSchema,
  createBrowserFacingOpenApiDocument,
  hasFeishuDocxReadCapability,
  workspaceSseEventSchema,
} from "./index.js";

describe("api schemas", () => {
  it("accepts a model request rejection without claiming a retryable business command", () => {
    expect(
      Value.Check(UpdateProviderDefaultModelResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: {
          kind: "validation_failed",
          reason: "provider_request_rejected",
          retryable: false,
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(ApiErrorResponseSchema, {
        error: {
          code: "provider_request_rejected",
          message: "Model request was rejected",
          retryable: false,
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(RefreshReferenceSummariesResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: {
          kind: "provider_unavailable",
          reason: "provider_request_rejected",
          retryable: false,
        },
      }),
    ).toBe(true);
  });
  it("recognizes both official Docx scopes as read capability", () => {
    expect(hasFeishuDocxReadCapability([FEISHU_DOCX_REQUIRED_USER_SCOPE])).toBe(true);
    expect(hasFeishuDocxReadCapability([FEISHU_DOCX_READWRITE_USER_SCOPE])).toBe(true);
    expect(hasFeishuDocxReadCapability(["im:chat.members:read"])).toBe(false);
  });

  it("validates dedicated Feishu H5 bootstrap and platform session contracts", () => {
    const relayProjectRef = createRelayProjectRef();
    const state = "a".repeat(43);
    expect(
      Value.Check(FeishuPlatformSessionBootstrapBodySchema, {
        relay_project_ref: relayProjectRef,
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuPlatformSessionBootstrapResponseSchema, {
        platform: "feishu",
        app_id: "cli_abcdefgh12345678",
        state,
        expires_at: "2026-08-26T00:05:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuPlatformSessionExchangeBodySchema, {
        relay_project_ref: relayProjectRef,
        state,
        authorization_code: "authorization-code",
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuPlatformSessionProjectionSchema, {
        platform: "feishu",
        project: { relay_project_ref: relayProjectRef, display_name: "Feishu MVP" },
        account: {
          account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Lin Fei",
        },
        membership: { label: "member" },
        session: {
          platform_session_ref: "relay_platform_session_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          expires_at: "2026-08-26T12:00:00.000Z",
          transport: "http_only_cookie",
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuPlatformSessionExchangeBodySchema, {
        relay_project_ref: relayProjectRef,
        state: "short",
        authorization_code: "authorization-code",
      }),
    ).toBe(false);
    expect(
      Value.Check(FeishuBrowserHandoffResponseSchema, {
        platform: "feishu",
        relay_project_ref: relayProjectRef,
        handoff_token: "b".repeat(43),
        expires_at: "2026-08-26T00:02:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(ConsumeFeishuBrowserHandoffBodySchema, {
        relay_project_ref: relayProjectRef,
        handoff_token: "b".repeat(43),
      }),
    ).toBe(true);
    expect(
      Value.Check(ConsumeFeishuBrowserHandoffBodySchema, {
        relay_project_ref: relayProjectRef,
        handoff_token: "short",
      }),
    ).toBe(false);
    expect(
      Value.Check(FeishuDocumentAuthorizationBootstrapResponseSchema, {
        platform: "feishu",
        app_id: "cli_abcdefgh12345678",
        state,
        authorization_scopes: ["docx:document:readonly", "offline_access"],
        expires_at: "2026-08-26T00:05:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuDocumentAuthorizationExchangeBodySchema, {
        state,
        authorization_code: "document-authorization-code",
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuDocumentAuthorizationProjectionSchema, {
        platform: "feishu",
        status: "authorized",
        authorized_at: "2026-08-26T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(FeishuDocumentAuthorizationBootstrapResponseSchema, {
        platform: "feishu",
        app_id: "cli_abcdefgh12345678",
        state,
        authorization_scopes: ["docx:document:readonly"],
        expires_at: "2026-08-26T00:05:00.000Z",
      }),
    ).toBe(false);
  });

  it("validates command envelopes with prefixed idempotency keys", () => {
    const schema = commandEnvelopeSchema(Type.Object({ body: Type.String() }));

    expect(
      Value.Check(schema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-04-30T00:00:00.000Z",
        payload: { body: "hello" },
      }),
    ).toBe(true);
    expect(
      Value.Check(schema, {
        command_id: createTaskId(),
        issued_at: "2026-04-30T00:00:00.000Z",
        payload: { body: "hello" },
      }),
    ).toBe(false);
  });

  it("validates command responses with invalidation hints", () => {
    const schema = commandResponseSchema(CommandDispositionBaseSchema);

    expect(
      Value.Check(schema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "accepted" },
        invalidates: [{ kind: "task", task_id: createTaskId() }, { kind: "approval" }],
      }),
    ).toBe(true);
  });

  it("validates owner-facing provider model discovery and update contracts", () => {
    expect(
      Value.Check(GetProviderModelsResponseSchema, {
        status: "available",
        models: ["gpt-5.5", "provider/model-a"],
      }),
    ).toBe(true);
    expect(
      Value.Check(UpdateProviderDefaultModelBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-08-17T00:00:00.000Z",
        payload: {
          default_model: "gpt-5.5",
          expected_default_model: "gpt-5-mini",
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(UpdateProviderDefaultModelResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "updated" },
        invalidates: [{ kind: "provider_config" }, { kind: "workspace" }, { kind: "bootstrap" }],
      }),
    ).toBe(true);
    expect(
      Value.Check(UpdateProviderDefaultModelBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-08-17T00:00:00.000Z",
        payload: {
          default_model: " gpt-5.5 ",
          expected_default_model: "gpt-5-mini",
        },
      }),
    ).toBe(false);
  });

  it("validates approval projections, decision commands, and SSE payloads", () => {
    const approvalId = createApprovalRequestId();
    const request = {
      approval_id: approvalId,
      request_kind: "command_execution",
      title: "Approve command",
      summary: "Codex wants to run npm install.",
      reason: "Install project dependencies.",
      requested_at: "2026-06-29T00:00:00.000Z",
      expires_at: "2026-06-29T00:05:00.000Z",
      task_id: createTaskId(),
      activity_ref: createActivityRef(),
      command: {
        text: "npm install",
        cwd_label: "run workspace",
        actions: [{ label: "Install dependencies", detail: "npm install" }],
        network: { host: "registry.npmjs.org", protocol: "https" },
      },
      decisions: [
        {
          decision_id: "allow_once",
          kind: "allow_once",
          label: "Allow once",
          tone: "primary",
        },
        {
          decision_id: "deny",
          kind: "deny",
          label: "Deny",
          tone: "danger",
        },
      ],
    };
    const pending = { state: "pending", request };
    const resolved = {
      state: "resolved",
      request,
      resolution: {
        decision_id: "allow_once",
        label: "Allow once",
        outcome: "accepted",
        decided_at: "2026-06-29T00:00:05.000Z",
        decided_by: {
          account_ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
          display_name: "Ada",
        },
      },
    };

    expect(Value.Check(ActiveApprovalProjectionSchema, { state: "none" })).toBe(true);
    expect(Value.Check(ActiveApprovalProjectionSchema, pending)).toBe(true);
    expect(Value.Check(ActiveApprovalProjectionSchema, resolved)).toBe(true);
    expect(
      Value.Check(DecideApprovalResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "accepted" },
        result: { approval: resolved },
        invalidates: [{ kind: "approval" }, { kind: "execution_status" }],
      }),
    ).toBe(true);
    expect(
      Value.Check(ApprovalChangedEventPayloadSchema, {
        approval: pending,
      }),
    ).toBe(true);
  });

  it("validates staged upload commands", () => {
    const relayProjectRef = createRelayProjectRef();
    const uploadId = createRelayUploadRef();
    const sha256 = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    expect(
      Value.Check(StartRelayUploadBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-06-26T00:00:00.000Z",
        payload: {
          relay_project_ref: relayProjectRef,
          purpose: "reference_file",
          file_name: "brief.md",
          size_bytes: 6,
          sha256,
          media_type: "text/markdown",
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(StartRelayUploadResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "started" },
        result: {
          upload: {
            upload_id: uploadId,
            relay_project_ref: relayProjectRef,
            purpose: "reference_file",
            file_name: "brief.md",
            size_bytes: 6,
            sha256,
            expires_at: "2026-06-26T00:10:00.000Z",
          },
          put: { method: "PUT", url: "https://uploads.example/brief.md" },
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(UploadReferenceFileBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-06-26T00:00:00.000Z",
        payload: {
          upload_id: uploadId,
          file_name: "brief.md",
          size_bytes: 6,
          sha256,
          note: "Initial reference",
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(ImportSkillZipBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-06-26T00:00:00.000Z",
        payload: {
          upload_id: uploadId,
          file_name: "skill.zip",
          size_bytes: 6,
          sha256,
          media_type: "application/zip",
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(UploadReferenceFileBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-06-26T00:00:00.000Z",
        payload: {
          file_name: "brief.md",
          content_base64: "YnJpZWYK",
        },
      }),
    ).toBe(false);
  });

  it("builds browser-facing OpenAPI documents from an explicit allowlist", () => {
    const document = createBrowserFacingOpenApiDocument({
      title: "Tenso Test API",
      version: "0.0.0",
      errorSchema: ApiErrorResponseSchema,
      routes: [
        {
          method: "post",
          path: "/api/v1/messages",
          summary: "Create a message",
          tags: ["messages"],
          querystring: Type.Object({
            trace: Type.Optional(Type.String()),
          }),
          requestBody: Type.Object({ body: Type.String() }),
          responses: {
            200: {
              description: "Created",
              schema: SendMainChatMessageResponseSchema,
            },
          },
        },
      ],
    });

    expect(document).toMatchObject({
      openapi: "3.1.0",
      info: {
        title: "Tenso Test API",
      },
      paths: {
        "/api/v1/messages": {
          post: {
            summary: "Create a message",
            parameters: [
              {
                name: "trace",
                in: "query",
                required: false,
              },
            ],
            requestBody: {
              required: true,
            },
          },
        },
      },
      components: {
        schemas: {
          ApiErrorResponse: ApiErrorResponseSchema,
        },
      },
    });
  });

  it("validates error and SSE envelopes", () => {
    expect(
      Value.Check(ApiErrorResponseSchema, {
        error: {
          code: "validation_failed",
          message: "Invalid request",
          retryable: false,
        },
      }),
    ).toBe(true);

    const sseSchema = workspaceSseEventSchema(Type.Object({ ready: Type.Boolean() }));
    expect(
      Value.Check(sseSchema, {
        event_id: "1",
        event_type: "connection.ready",
        occurred_at: "2026-04-30T00:00:00.000Z",
        payload: { ready: true },
      }),
    ).toBe(true);
  });

  it("keeps query invalidation hints strict", () => {
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "workspace" })).toBe(true);
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "worklist" })).toBe(true);
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "read_state" })).toBe(true);
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "project_timeline" })).toBe(true);
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "skills" })).toBe(true);
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "artifacts" })).toBe(true);
    expect(Value.Check(QueryInvalidationHintSchema, { kind: "task" })).toBe(false);
  });

  it("validates provider usage overview and project timeline responses", () => {
    const breakdown = {
      input_tokens: 10,
      cached_input_tokens: 2,
      output_tokens: 5,
      reasoning_output_tokens: 1,
      total_tokens: 16,
      event_count: 1,
    };
    const usage = {
      total_tokens: 16,
      totals: breakdown,
      by_source: [
        {
          source: "workspace_write_run",
          label: "Implementation",
          category: "implementation",
          ...breakdown,
        },
      ],
      by_model: [{ model: "gpt-5.5", ...breakdown }],
      recent_windows: {
        today: breakdown,
        last_7_days: breakdown,
        last_30_days: breakdown,
      },
    };

    expect(Value.Check(ProviderUsageProjectionSchema, usage)).toBe(true);
    expect(Value.Check(ProviderUsageProjectionSchema, { total_tokens: 16 })).toBe(false);
    expect(
      Value.Check(ProjectTimelineResponseSchema, {
        generated_at: "2026-07-01T00:00:00.000Z",
        usage_overview: usage,
        items: [
          {
            id: "task_accepted:1",
            kind: "task_accepted",
            occurred_at: "2026-07-01T00:00:00.000Z",
            title: "Task accepted",
            task_id: createTaskId(),
            workflow_ref: createWorkflowInvocationRef(),
            status: "completed",
            token_usage: breakdown,
            usage_sources: [
              {
                source: "workspace_write_run",
                label: "Implementation",
                category: "implementation",
                ...breakdown,
              },
            ],
            usage_models: [{ model: "gpt-5.5", ...breakdown }],
            trace_card: {
              tone: "success",
              origin: {
                title: "Launch scope",
                summary: "Compressed Scratchpad origin.",
                unavailable_reason: "Source message refs unavailable.",
              },
              decisions: [{ summary: "Ship the first page.", source: "scratchpad" }],
              contract: { goal: "Build page", scope: ["Create the main route"] },
              links: [
                { kind: "worklist_task", label: "Open Worklist Task", task_id: createTaskId() },
              ],
            },
          },
          {
            id: "task_update:1",
            kind: "task_update",
            occurred_at: "2026-07-01T00:01:00.000Z",
            title: "Task completed",
            task_id: createTaskId(),
            activity_ref: createActivityRef(),
            run_result_id: createRunResultId(),
            update_state: "completed",
            status: "completed",
            trace_card: {
              tone: "success",
              result: { summary: "Implemented the page." },
              changes: {
                items: [{ status: "unknown", path: "src/page.tsx" }],
                total_count: 1,
                truncated: false,
              },
              verification: { checks: "passed" },
              promotion: {
                status: "promoted",
                commit_oid: "abc123",
                commit_short_oid: "abc123",
              },
              links: [
                { kind: "worklist_task", label: "Open Worklist Task", task_id: createTaskId() },
              ],
            },
          },
          {
            id: "checkpoint:1",
            kind: "checkpoint",
            occurred_at: "2026-07-01T00:02:00.000Z",
            title: "Completed 1 task",
            message_id: createMessageId(),
            status: "completed",
            trace_card: {
              tone: "success",
              checkpoint: {
                counters: { completed: 1, failed: 0, remaining: 0 },
                items: [
                  {
                    task_id: createTaskId(),
                    title: "Build page",
                    status: "done",
                    summary: "Done.",
                  },
                ],
              },
              links: [
                { kind: "chat_message", label: "Open in Chat", message_id: createMessageId() },
              ],
            },
          },
        ],
      }),
    ).toBe(true);
  });

  it("validates worklist SSE events", () => {
    const sseSchema = workspaceSseEventSchema(Type.Object({ ready: Type.Boolean() }));

    expect(
      Value.Check(sseSchema, {
        event_id: "1",
        event_type: "worklist.changed",
        occurred_at: "2026-04-30T00:00:00.000Z",
        payload: { ready: true },
      }),
    ).toBe(true);
  });

  it("validates phase 4 message and command projections", () => {
    const message = {
      id: createMessageId(),
      scope: { kind: "main_chat" },
      author: {
        kind: "human",
        ref: "relay_account_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        display_name: "Ada",
      },
      message_kind: "user_text",
      body: "Ship the first workspace slice.",
      refs: {
        scratchpad_source: "include",
        reference_file: {
          path: "docs/reference/files/brief.md",
          name: "brief.md",
          source: "human_upload",
          category: "file",
          blob_oid: "abcdef",
          size_bytes: 128,
          text_read: {
            can_read: true,
          },
        },
      },
      created_at: "2026-05-18T00:00:00.000Z",
    };

    expect(Value.Check(MessageProjectionSchema, message)).toBe(true);
    const feedbackTaskId = createTaskId();
    const moduleId = createTaskModuleId();
    const workflowRef = createWorkflowInvocationRef();
    const feedbackMessage = {
      id: createMessageId(),
      scope: { kind: "main_chat" },
      author: {
        kind: "agent",
        ref: "tutti",
        display_name: "Tenso",
      },
      message_kind: "agent_text",
      body: "Completed 1 task",
      refs: {
        scratchpad_source: "exclude",
        worklist_feedback: {
          kind: "worklist_terminal",
          status: "completed",
          reason: "all_tasks_done",
          title: "Completed 1 task",
          feedback_key: "worklist-completed:1:test",
          counters: {
            completed: 1,
            failed: 0,
            remaining: 0,
          },
          items: [
            {
              task_id: feedbackTaskId,
              title: "Build landing page",
              status: "done",
              module_name: "Frontend",
              summary: "Implemented the page.",
              latest_run_result_id: createRunResultId(),
            },
          ],
        },
      },
      created_at: "2026-05-18T00:01:00.000Z",
    };
    expect(Value.Check(MessageProjectionSchema, feedbackMessage)).toBe(true);
    expect(
      Value.Check(MessageProjectionSchema, {
        id: createMessageId(),
        scope: { kind: "main_chat" },
        author: {
          kind: "agent",
          ref: "tutti",
          display_name: "Tenso",
        },
        message_kind: "agent_text",
        body: "Task completed",
        refs: {
          scratchpad_source: "exclude",
          task_result: {
            kind: "task_result",
            status: "completed",
            title: "Task completed",
            task_id: feedbackTaskId,
            task_title: "Build landing page",
            result_key: "task-result:done:test",
            summary: "Implemented the page.",
            module_name: "Frontend",
            latest_run_result_id: createRunResultId(),
            final_note: "Preview is ready.",
            generated_files: [
              {
                path: "docs/reference/reports/page.md",
                name: "page.md",
                group: "reports",
                size_bytes: 128,
                media_type: "text/markdown",
              },
            ],
          },
        },
        created_at: "2026-05-18T00:01:30.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(MessageProjectionSchema, {
        id: createMessageId(),
        scope: { kind: "main_chat" },
        author: {
          kind: "agent",
          ref: "tutti",
          display_name: "Tenso",
        },
        message_kind: "agent_text",
        body: "Compiled 1 task into Worklist",
        refs: {
          scratchpad_source: "exclude",
          worklist_compile: {
            kind: "worklist_compile",
            workflow_ref: workflowRef,
            title: "Compiled 1 task into Worklist",
            task_count: 1,
            tasks: [
              {
                task_id: feedbackTaskId,
                title: "Build landing page",
                summary: "Implement the page.",
                status: "todo",
                module_id: moduleId,
                module_name: "Frontend",
              },
            ],
          },
        },
        created_at: "2026-05-18T00:02:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(MessageProjectionSchema, {
        id: createMessageId(),
        scope: { kind: "main_chat" },
        author: {
          kind: "agent",
          ref: "tutti",
          display_name: "Tenso",
        },
        message_kind: "agent_text",
        body: "Preview updated",
        refs: {
          scratchpad_source: "exclude",
          artifact_preview: {
            kind: "artifact_preview",
            title: "Preview updated",
            status: "updated",
            task_id: feedbackTaskId,
            run_result_id: createRunResultId(),
          },
        },
        created_at: "2026-05-18T00:03:00.000Z",
      }),
    ).toBe(true);
    expect(
      Value.Check(SendMainChatMessageResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "created" },
        result: { message },
        invalidates: [{ kind: "messages", scope: "main_chat" }],
      }),
    ).toBe(true);
    expect(
      Value.Check(GetMessagesRequestSchema, {
        anchor: "latest",
        around: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        limit: 50,
      }),
    ).toBe(true);
    expect(
      Value.Check(SendMainChatMessageResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "interrupted", retry_with_new_command_id: true },
        invalidates: [{ kind: "messages", scope: "main_chat" }],
      }),
    ).toBe(true);

    expect(
      Value.Check(ScratchpadProjectionSchema, {
        id: "current",
        state: "submitted",
        topic: "Landing page",
        background_summary: "Ready for implementation.",
        current_consensus: ["Ship the page."],
        open_questions: [],
        task_changes: ["Build landing page"],
        updated_at: "2026-05-18T00:00:00.000Z",
        submitted_by_activity_ref: createActivityRef(),
        submitted_by_workflow_ref: workflowRef,
        submitted_at: "2026-05-18T00:01:00.000Z",
        receipts: [
          {
            workflow_ref: workflowRef,
            activity_ref: createActivityRef(),
            topic: "Landing page",
            background_summary: "Ready for implementation.",
            current_consensus: ["Ship the page."],
            open_questions: [],
            task_changes: ["Build landing page"],
            submitted_at: "2026-05-18T00:01:00.000Z",
            compiled_tasks: [
              {
                task_id: feedbackTaskId,
                title: "Build landing page",
                summary: "Implement the page.",
                status: "todo",
                module_id: moduleId,
                module_name: "Frontend",
              },
            ],
          },
        ],
      }),
    ).toBe(true);
  });

  it("validates phase 4 empty snapshots", () => {
    expect(
      Value.Check(ScratchpadProjectionSchema, {
        id: "current",
        state: "empty",
        topic: "",
        background_summary: "",
        current_consensus: [],
        open_questions: [],
        task_changes: [],
        receipts: [],
      }),
    ).toBe(true);

    expect(
      Value.Check(WorklistProjectionSchema, {
        modules: [],
      }),
    ).toBe(true);

    expect(
      Value.Check(ExecutionStatusProjectionSchema, {
        status: "idle",
        summary: "Idle",
        updated_at: "2026-05-18T00:00:00.000Z",
      }),
    ).toBe(true);

    expect(
      Value.Check(ExecutionStatusProjectionSchema, {
        status: "pending",
        summary: "Waiting for approval: npm install",
        blocked_by: {
          kind: "approval",
          approval_id: createApprovalRequestId(),
        },
        updated_at: "2026-05-18T00:00:00.000Z",
      }),
    ).toBe(true);

    expect(
      Value.Check(ExecutionStatusProjectionSchema, {
        status: "running",
        summary: "Running task: Build the first screen.",
        active_activity: {
          activity_ref: createActivityRef(),
          activity_kind: "run",
          started_at: "2026-05-18T00:00:00.000Z",
        },
        active_activities: [
          {
            activity_ref: createActivityRef(),
            activity_kind: "run",
            started_at: "2026-05-18T00:00:00.000Z",
          },
          {
            activity_ref: createActivityRef(),
            activity_kind: "procedure",
            workflow_ref: createWorkflowInvocationRef(),
            workflow_kind: "scratchpad_refresh",
            lane: "scratchpad_background",
            started_at: "2026-05-18T00:00:01.000Z",
          },
        ],
        updated_at: "2026-05-18T00:00:02.000Z",
      }),
    ).toBe(true);

    const runtimeActivityRef = createActivityRef();
    expect(
      Value.Check(ExecutionStatusProjectionSchema, {
        status: "running",
        summary: "Running task: Build the first screen.",
        active_activity: {
          activity_ref: runtimeActivityRef,
          activity_kind: "run",
          started_at: "2026-05-18T00:00:00.000Z",
        },
        runtime: {
          activity_ref: runtimeActivityRef,
          current_action: "analyzing_task",
          current_action_detail: "Reviewing changes",
          current_action_started_at: "2026-05-18T00:00:03.000Z",
        },
        updated_at: "2026-05-18T00:00:04.000Z",
      }),
    ).toBe(true);
  });

  it("validates read-state summary and mark-read command responses", () => {
    const readState = {
      generated_at: "2026-05-18T00:00:00.000Z",
      scopes: {
        chat: {
          scope: "chat",
          latest_event_cursor: 3,
          read_event_cursor: 2,
          has_unread: true,
          updated_at: "2026-05-18T00:01:00.000Z",
        },
        worklist: {
          scope: "worklist",
          latest_event_cursor: 1,
          read_event_cursor: 1,
          has_unread: false,
          updated_at: "2026-05-18T00:02:00.000Z",
        },
        references: {
          scope: "references",
          latest_event_cursor: 2,
          read_event_cursor: 0,
          has_unread: true,
          updated_at: "2026-05-18T00:03:00.000Z",
        },
        skills: {
          scope: "skills",
          latest_event_cursor: 0,
          read_event_cursor: 0,
          has_unread: false,
        },
      },
    };

    expect(Value.Check(ReadStateSummaryProjectionSchema, readState)).toBe(true);
    expect(
      Value.Check(MarkReadResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "marked" },
        result: { read_state: readState },
        invalidates: [{ kind: "read_state" }, { kind: "bootstrap" }],
      }),
    ).toBe(true);
  });

  it("validates phase 4 worklist projections", () => {
    const moduleId = createTaskModuleId();
    const taskId = createTaskId();
    const activityRef = createActivityRef();

    expect(
      Value.Check(WorklistProjectionSchema, {
        modules: [
          {
            module: {
              id: moduleId,
              name: "Collaboration State",
              order: 1,
              archived: false,
              created_at: "2026-05-18T00:00:00.000Z",
            },
            tasks: [
              {
                id: taskId,
                module_id: moduleId,
                title: "Implement message repository",
                summary: "Persist and read main chat messages.",
                status: "running",
                order: 1,
                current_activity_ref: activityRef,
                created_from_workflow_ref: createWorkflowInvocationRef(),
                created_at: "2026-05-18T00:00:00.000Z",
                updated_at: "2026-05-18T00:01:00.000Z",
              },
            ],
          },
        ],
        updated_at: "2026-05-18T00:01:00.000Z",
      }),
    ).toBe(true);
  });

  it("validates Phase 7 scheduler and task result projections", () => {
    const taskId = createTaskId();
    const activityRef = createActivityRef();

    expect(
      Value.Check(RunSchedulerNowResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: {
          kind: "scheduled",
          task_id: taskId,
          activity_ref: activityRef,
          queued_task_ids: [taskId],
        },
        invalidates: [
          { kind: "worklist" },
          { kind: "task", task_id: taskId },
          { kind: "execution_status" },
        ],
      }),
    ).toBe(true);

    expect(
      Value.Check(RunSchedulerNowResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: {
          kind: "provider_unavailable",
          reason: "provider_model_unavailable",
          retryable: false,
        },
      }),
    ).toBe(true);
  });

  it("validates Phase 8 recovery summary projections", () => {
    const recoverySummaryId = createRecoverySummaryId();
    const activityRef = createActivityRef();
    const summary = {
      recovery_summary_id: recoverySummaryId,
      summary: "Recovered one interrupted Run.",
      affected_activities: [activityRef],
      affected_activity_count: 1,
      created_at: "2026-05-26T00:00:00.000Z",
    };

    expect(
      Value.Check(GetRecoverySummariesResponseSchema, {
        items: [summary],
        page: {
          has_more: false,
          limit: 50,
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(GetRecoverySummaryResponseSchema, {
        recovery_summary: summary,
      }),
    ).toBe(true);
    expect(
      Value.Check(GetRecoverySummaryResponseSchema, {
        recovery_summary: {
          ...summary,
          affected_activity_count: -1,
        },
      }),
    ).toBe(false);
  });

  it("validates phase 6 viewer and reference files projections", () => {
    const snapshot = {
      source: "mainline",
      branch: "tutti/mainline",
      head: {
        oid: "1234567890abcdef",
        short_oid: "1234567890ab",
      },
      mainline_clean: true,
      generated_at: "2026-05-20T00:00:00.000Z",
    };
    const treeEntry = {
      path: "docs/reference/brief.md",
      name: "brief.md",
      kind: "file",
      depth: 2,
      parent_path: "docs/reference",
      size_bytes: 128,
      blob_oid: "abcdef",
      extension: "md",
      language_hint: "markdown",
      text_read: {
        can_read: true,
      },
    };

    expect(
      Value.Check(GetViewerTreeResponseSchema, {
        snapshot,
        root: {
          path: "",
          name: "",
          kind: "directory",
          depth: 0,
          text_read: {
            can_read: false,
            blocked_reason: "directory",
          },
        },
        items: [treeEntry],
        page: {
          has_more: false,
          limit: 200,
        },
      }),
    ).toBe(true);

    expect(
      Value.Check(GetViewerFileResponseSchema, {
        snapshot,
        file: {
          path: "docs/reference/brief.md",
          name: "brief.md",
          kind: "file",
          size_bytes: 128,
          blob_oid: "abcdef",
          extension: "md",
          language_hint: "markdown",
        },
        content: {
          kind: "text",
          encoding: "utf-8",
          text: "# Brief\n",
          truncated: false,
          bytes_returned: 8,
          total_bytes: 8,
          line_count: 2,
        },
      }),
    ).toBe(true);

    expect(
      Value.Check(GetProjectDocsResponseSchema, {
        snapshot,
        docs: [
          {
            doc_key: "product",
            path: "product.md",
            status: "missing",
          },
          {
            doc_key: "tech",
            path: "tech.md",
            status: "available",
            size_bytes: 128,
            blob_oid: "abcdef",
          },
        ],
      }),
    ).toBe(true);

    expect(
      Value.Check(GetReferenceFilesResponseSchema, {
        snapshot,
        directory: {
          path: "docs/reference",
          status: "available",
          index_path: "docs/reference/README.md",
          files_path: "docs/reference/files",
          images_path: "docs/reference/images",
          index_status: "available",
        },
        items: [
          {
            path: "docs/reference/files/brief.md",
            name: "brief.md",
            category: "file",
            size_bytes: 128,
            media_type: "text/markdown",
            extension: "md",
            language_hint: "markdown",
            blob_oid: "abcdef",
            text_read: {
              can_read: true,
            },
            summary: {
              status: "available",
              text: "Brief contains product notes for onboarding.",
              generated_at: "2026-05-20T00:00:00.000Z",
              source_blob_oid: "abcdef",
              read_paths: ["docs/reference/files/brief.md"],
            },
          },
        ],
        page: {
          has_more: false,
          limit: 200,
        },
      }),
    ).toBe(true);

    expect(
      Value.Check(RefreshReferenceSummariesResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "accepted" },
        result: {
          activity_ref: createActivityRef(),
          workflow_ref: createWorkflowInvocationRef(),
          target_count: 1,
        },
        invalidates: [{ kind: "execution_status" }, { kind: "bootstrap" }],
      }),
    ).toBe(true);
    expect(
      Value.Check(RefreshReferenceSummariesResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: {
          kind: "provider_unavailable",
          reason: "provider_network_error",
          retryable: true,
        },
      }),
    ).toBe(true);

    expect(
      Value.Check(GetViewerAssetRequestSchema, {
        path: "docs/reference/images/mockup.png",
        variant: "thumbnail",
        v: "abcdef",
      }),
    ).toBe(true);

    expect(
      Value.Check(InitializeProjectDocsResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "created" },
        result: {
          docs: [
            {
              doc_key: "product",
              path: "product.md",
              status: "available",
              size_bytes: 128,
              blob_oid: "abcdef",
            },
          ],
          created_paths: ["product.md"],
          commit_oid: "1234567890abcdef",
        },
        invalidates: [{ kind: "viewer" }, { kind: "workspace" }],
      }),
    ).toBe(true);

    expect(
      Value.Check(ContextSyncResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "accepted" },
        result: {
          activity_ref: createActivityRef(),
          workflow_ref: createWorkflowInvocationRef(),
        },
      }),
    ).toBe(true);
  });

  it("validates Phase 9.1 skill management projections and commands", () => {
    const skill = {
      name: "read-main-chat",
      description: "Read bounded main chat context.",
      short_description: "Read chat",
      enabled: true,
      source: "user",
      updated_at: "2026-06-02T00:00:00.000Z",
    };
    const skillDetail = {
      ...skill,
      skill_md:
        "---\nname: read-main-chat\ndescription: Read bounded main chat context.\n---\n\n# Skill\n",
    };

    expect(Value.Check(GetSkillsResponseSchema, { items: [skill] })).toBe(true);
    expect(Value.Check(GetSkillResponseSchema, { skill: skillDetail })).toBe(true);
    expect(
      Value.Check(GetSkillsResponseSchema, { items: [{ ...skill, source: "built_in" }] }),
    ).toBe(false);
    expect(Value.Check(GetSkillsResponseSchema, { items: [{ ...skill, name: "../bad" }] })).toBe(
      false,
    );
    expect(
      Value.Check(ImportSkillZipResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "created", skill_name: "read-main-chat" },
        result: { skill: skillDetail },
        invalidates: [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }],
      }),
    ).toBe(true);
    expect(
      Value.Check(DeleteSkillResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "not_found", skill_name: "read-main-chat" },
        invalidates: [{ kind: "skills" }, { kind: "read_state" }, { kind: "bootstrap" }],
      }),
    ).toBe(true);
  });

  it("validates Artifacts manifest and projections", () => {
    expect(
      Value.Check(ArtifactManifestSchema, {
        version: 1,
        artifact: {
          title: "Landing Page",
          kind: "static",
          root: "dist",
          entry: "index.html",
          network: true,
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(ArtifactManifestSchema, {
        version: 1,
        artifact: {
          title: "Dashboard Preview",
          kind: "server",
          cwd: ".",
          entry: "/",
          network: false,
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(ArtifactManifestSchema, {
        version: 1,
        artifact: {
          title: "Bad Preview",
          kind: "server",
          cwd: ".",
          entry: "/",
          network: false,
          script: "artifact:preview",
        },
      }),
    ).toBe(false);
    for (const missingField of ["cwd", "entry", "network"] as const) {
      const artifact: Record<string, unknown> = {
        title: "Incomplete Preview",
        kind: "server",
        cwd: ".",
        entry: "/",
        network: false,
      };
      delete artifact[missingField];
      expect(Value.Check(ArtifactManifestSchema, { version: 1, artifact })).toBe(false);
    }
    for (const missingField of ["root", "entry", "network"] as const) {
      const artifact: Record<string, unknown> = {
        title: "Incomplete Static Preview",
        kind: "static",
        root: "dist",
        entry: "index.html",
        network: false,
      };
      delete artifact[missingField];
      expect(Value.Check(ArtifactManifestSchema, { version: 1, artifact })).toBe(false);
    }
    for (const [kind, pathField] of [
      ["static", "root"],
      ["static", "entry"],
      ["server", "cwd"],
      ["server", "entry"],
    ] as const) {
      const artifact =
        kind === "static"
          ? {
              title: "Empty Static Path",
              kind,
              root: "dist",
              entry: "index.html",
              network: false,
            }
          : {
              title: "Empty Server Path",
              kind,
              cwd: ".",
              entry: "/",
              network: false,
            };
      artifact[pathField] = "";
      expect(Value.Check(ArtifactManifestSchema, { version: 1, artifact })).toBe(false);
    }
    for (const legacyField of ["root", "script", "ready_path", "port"] as const) {
      expect(
        Value.Check(ArtifactManifestSchema, {
          version: 1,
          artifact: {
            title: "Legacy Preview",
            kind: "server",
            cwd: ".",
            entry: "/",
            network: false,
            [legacyField]:
              legacyField === "port"
                ? 4173
                : legacyField === "script"
                  ? "artifact:preview"
                  : legacyField === "root"
                    ? "dist"
                    : "/health",
          },
        }),
      ).toBe(false);
    }
    expect(
      Value.Check(ArtifactManifestSchema, {
        version: 1,
        artifact: {
          title: "Invalid Static Preview",
          kind: "static",
          root: "dist",
          entry: "index.html",
          network: false,
          cwd: ".",
        },
      }),
    ).toBe(false);
    expect(
      Value.Check(GetArtifactsResponseSchema, {
        artifact: {
          status: "declared",
          preview_generation: "artifact_preview_1",
          artifact: {
            title: "Landing Page",
            kind: "static",
            network: true,
          },
          preview: {
            status: "ready",
            url: "/artifacts/preview/",
          },
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(GetArtifactsResponseSchema, {
        artifact: {
          status: "invalid",
          error: {
            code: "invalid_json",
            message: "Artifact manifest is not valid JSON",
          },
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(IssueArtifactPreviewSessionBodySchema, {
        command_id: createIdempotencyKey(),
        issued_at: "2026-07-29T00:00:00.000Z",
        payload: {},
      }),
    ).toBe(true);
    expect(
      Value.Check(IssueArtifactPreviewSessionResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "issued" },
        result: {
          bootstrap_url:
            "https://opaque.preview.tenso.work/__tutti_preview_bootstrap#token=visible-once",
          expires_at: "2026-07-29T00:05:00.000Z",
        },
      }),
    ).toBe(true);
    expect(
      Value.Check(IssueArtifactPreviewSessionResponseSchema, {
        command_id: createIdempotencyKey(),
        disposition: { kind: "preview_not_ready", status: "failed" },
      }),
    ).toBe(true);
  });
});
