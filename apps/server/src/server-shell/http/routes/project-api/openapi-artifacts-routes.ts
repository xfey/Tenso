import {
  GetArtifactsResponseSchema,
  CompletedResultDownloadStatusSchema,
  CompletedResultQuerySchema,
  CompletedResultFileQuerySchema,
  GetCompletedResultResponseSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";

export const HOST_PROJECT_ARTIFACTS_OPENAPI_ROUTES = [
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/download`,
    tags: ["artifacts"],
    summary: "Prepare an immutable result for direct R2 download.",
    requestBody: CompletedResultFileQuerySchema,
    responses: {
      200: {
        description: "Download preparation status.",
        schema: CompletedResultDownloadStatusSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/download`,
    tags: ["artifacts"],
    summary: "Read download preparation status.",
    querystring: CompletedResultFileQuerySchema,
    responses: {
      200: {
        description: "Download preparation status.",
        schema: CompletedResultDownloadStatusSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/download/file`,
    tags: ["artifacts"],
    summary: "Authorize and redirect to a short-lived R2 download.",
    querystring: CompletedResultFileQuerySchema,
    responses: { 302: { description: "Private download location; file bytes bypass Relay." } },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts/results`,
    tags: ["artifacts"],
    summary: "Read one completed result and its immutable deliverable files.",
    querystring: CompletedResultQuerySchema,
    responses: {
      200: {
        description: "Completed result, or null when none exists.",
        schema: GetCompletedResultResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts/results/file`,
    tags: ["artifacts"],
    summary: "Download a deliverable from the selected completed checkpoint.",
    querystring: CompletedResultFileQuerySchema,
    responses: {
      200: {
        description: "Original file bytes as an attachment.",
        contentType: "application/octet-stream",
        schema: { type: "string", format: "binary" },
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts`,
    summary: "Read the current artifact manifest projection.",
    tags: ["artifacts"],
    responses: {
      200: {
        description: "Current artifact projection.",
        schema: GetArtifactsResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/artifacts/preview/lease`,
    summary: "Acquire or renew the current viewer's Artifact preview lease.",
    tags: ["artifacts"],
    responses: {
      204: {
        description: "Artifact preview lease renewed.",
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
