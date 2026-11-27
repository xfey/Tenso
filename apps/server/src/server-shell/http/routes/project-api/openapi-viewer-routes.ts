import {
  ContextSyncBodySchema,
  ContextSyncResponseSchema,
  GetProjectDocRequestSchema,
  GetProjectDocResponseSchema,
  GetProjectDocsResponseSchema,
  GetReferenceFilesRequestSchema,
  GetReferenceFilesResponseSchema,
  GetViewerAssetRequestSchema,
  GetViewerFileRequestSchema,
  GetViewerFileResponseSchema,
  GetViewerTreeRequestSchema,
  GetViewerTreeResponseSchema,
  InitializeProjectDocsBodySchema,
  InitializeProjectDocsResponseSchema,
  ProjectDocKeySchema,
  RefreshReferenceSummariesBodySchema,
  RefreshReferenceSummariesResponseSchema,
  UploadReferenceFileBodySchema,
  UploadReferenceFileResponseSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { BinaryAssetResponseSchema } from "./schemas.js";
import { pathParameter } from "./openapi-path-parameters.js";

export const HOST_PROJECT_VIEWER_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs`,
    summary: "List project docs from the committed mainline snapshot.",
    tags: ["viewer"],
    responses: {
      200: { description: "Project docs projection.", schema: GetProjectDocsResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs/{doc_key}`,
    summary: "Read one project doc from the committed mainline snapshot.",
    tags: ["viewer"],
    parameters: [pathParameter("doc_key", ProjectDocKeySchema, "Project doc key.")],
    querystring: GetProjectDocRequestSchema,
    responses: {
      200: { description: "Project doc content projection.", schema: GetProjectDocResponseSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs/init`,
    summary: "Initialize missing project docs.",
    tags: ["viewer", "commands"],
    requestBody: InitializeProjectDocsBodySchema,
    responses: {
      200: {
        description: "Project docs initialization disposition.",
        schema: InitializeProjectDocsResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/project-docs/context-sync`,
    summary: "Start project docs context sync planning.",
    tags: ["viewer", "commands"],
    requestBody: ContextSyncBodySchema,
    responses: {
      200: { description: "Context sync command disposition.", schema: ContextSyncResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/tree`,
    summary: "Read a repository tree projection from committed mainline.",
    tags: ["viewer"],
    querystring: GetViewerTreeRequestSchema,
    responses: {
      200: { description: "Viewer tree projection.", schema: GetViewerTreeResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/files`,
    summary: "Read a repository file projection from committed mainline.",
    tags: ["viewer"],
    querystring: GetViewerFileRequestSchema,
    responses: {
      200: { description: "Viewer file projection.", schema: GetViewerFileResponseSchema },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/viewer/assets`,
    summary: "Read a safe binary viewer asset from committed mainline.",
    tags: ["viewer"],
    querystring: GetViewerAssetRequestSchema,
    responses: {
      200: {
        description: "Binary viewer asset.",
        contentType: "application/octet-stream",
        schema: BinaryAssetResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/references/files`,
    summary: "List reference files from docs/reference.",
    tags: ["references"],
    querystring: GetReferenceFilesRequestSchema,
    responses: {
      200: { description: "Reference files projection.", schema: GetReferenceFilesResponseSchema },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/references/files`,
    summary: "Upload a reference file and add the chat upload event.",
    tags: ["references", "commands"],
    requestBody: UploadReferenceFileBodySchema,
    responses: {
      200: {
        description: "Reference upload command disposition.",
        schema: UploadReferenceFileResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/references/summaries/refresh`,
    summary: "Refresh generated summaries for reference files.",
    tags: ["references", "commands"],
    requestBody: RefreshReferenceSummariesBodySchema,
    responses: {
      200: {
        description: "Reference summary refresh command disposition.",
        schema: RefreshReferenceSummariesResponseSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
