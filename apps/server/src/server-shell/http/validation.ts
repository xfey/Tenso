import { redactText, redactValue } from "@tutti/shared/utils";
import type { ApiErrorCode, ApiErrorResponse } from "@tutti/shared/schemas/api";
import type { FastifyInstance } from "fastify";

export type RouteValidationIssue = {
  path: string;
  message: string;
  keyword?: string;
  params?: unknown;
};

const API_ERROR_CODES = new Set<ApiErrorCode>([
  "collaboration_paused",
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "validation_failed",
  "provider_not_configured",
  "provider_auth_invalid",
  "provider_quota_or_billing_required",
  "provider_rate_limited",
  "provider_model_unavailable",
  "provider_network_error",
  "provider_request_rejected",
  "relay_session_invalid",
  "project_membership_required",
  "command_replay_mismatch",
  "repo_snapshot_unavailable",
  "host_unavailable",
  "skill_read_limit_exceeded",
  "skill_state_changed",
  "skill_locally_modified",
  "skill_catalog_changed",
  "internal_error",
]);

function isApiErrorCode(value: string): value is ApiErrorCode {
  return API_ERROR_CODES.has(value as ApiErrorCode);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? redactText(value) : undefined;
}

function getErrorMessage(error: unknown): string {
  if (isRecord(error) && typeof error.message === "string") {
    return redactText(error.message);
  }

  return "Unknown error";
}

function getValidationArray(error: unknown): unknown[] | undefined {
  if (!isRecord(error) || !Array.isArray(error.validation)) {
    return undefined;
  }

  return error.validation.map((entry: unknown) => entry);
}

export function normalizeValidationIssues(validation: unknown): RouteValidationIssue[] {
  if (!Array.isArray(validation)) {
    return [];
  }

  return validation.map((entry) => {
    if (!isRecord(entry)) {
      return {
        path: "",
        message: "Invalid request",
      };
    }

    const issue: RouteValidationIssue = {
      path: stringField(entry, "instancePath") ?? stringField(entry, "dataPath") ?? "",
      message: stringField(entry, "message") ?? "Invalid request",
    };

    const keyword = stringField(entry, "keyword");
    if (keyword !== undefined) {
      issue.keyword = keyword;
    }

    if (entry.params !== undefined) {
      issue.params = redactValue(entry.params);
    }

    return issue;
  });
}

export function toValidationErrorResponse(error: unknown): ApiErrorResponse {
  const validation = getValidationArray(error);

  return {
    error: {
      code: "bad_request",
      message: "Request shape is invalid",
      retryable: false,
      details: {
        message: getErrorMessage(error),
        issues: normalizeValidationIssues(validation),
      },
    },
  };
}

function apiErrorCodeForStatus(statusCode: number): ApiErrorCode {
  if (statusCode === 401) {
    return "unauthorized";
  }

  if (statusCode === 403) {
    return "forbidden";
  }

  if (statusCode === 404) {
    return "not_found";
  }

  if (statusCode === 409) {
    return "conflict";
  }

  if (statusCode === 422) {
    return "validation_failed";
  }

  return "internal_error";
}

function apiErrorCodeFromError(error: unknown, statusCode: number): ApiErrorCode {
  if (isRecord(error) && typeof error.code === "string" && isApiErrorCode(error.code)) {
    return error.code;
  }

  return apiErrorCodeForStatus(statusCode);
}

function statusCodeFromError(error: unknown): number {
  const statusCode = isRecord(error) ? error.statusCode : undefined;

  if (typeof statusCode !== "number" || statusCode < 400 || statusCode > 599) {
    return 500;
  }

  return statusCode;
}

export function toApiErrorResponse(error: unknown): ApiErrorResponse {
  const statusCode = statusCodeFromError(error);

  return {
    error: {
      code: apiErrorCodeFromError(error, statusCode),
      message: statusCode >= 500 ? "Internal server error" : getErrorMessage(error),
      retryable: statusCode >= 500,
    },
  };
}

export function registerApiErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (getValidationArray(error) !== undefined) {
      const response = toValidationErrorResponse(error);
      if (/^[A-Za-z0-9_-]{1,128}$/u.test(request.id)) response.error.request_id = request.id;
      void reply.status(400).send(response);
      return;
    }

    const statusCode = statusCodeFromError(error);
    if (statusCode >= 500) {
      request.log.error({ err: error }, "Unhandled host request error");
    }

    const response = toApiErrorResponse(error);
    if (/^[A-Za-z0-9_-]{1,128}$/u.test(request.id)) response.error.request_id = request.id;
    void reply.status(statusCode).send(response);
  });
}
