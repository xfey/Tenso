import {
  ApiErrorResponseSchema,
  DeleteSkillBodySchema,
  DeleteSkillResponseSchema,
  GetSkillResponseSchema,
  GetSkillsResponseSchema,
  ImportSkillZipBodySchema,
  ImportSkillZipResponseSchema,
  type BrowserFacingOpenApiRoute,
} from "@tutti/shared/schemas/api";

import { HOST_PROJECT_API_BASE_PATH } from "./constants.js";
import { SkillNamePathParameter } from "./openapi-path-parameters.js";

export const HOST_PROJECT_SKILLS_OPENAPI_ROUTES = [
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/skills`,
    summary: "List host machine-local user skills.",
    tags: ["skills"],
    responses: {
      200: { description: "User skills projection.", schema: GetSkillsResponseSchema },
      413: {
        description: "Feishu preview list budget exceeded; no partial list.",
        schema: ApiErrorResponseSchema,
      },
    },
  },
  {
    method: "get",
    path: `${HOST_PROJECT_API_BASE_PATH}/skills/{skill_name}`,
    summary: "Read one host machine-local user skill.",
    tags: ["skills"],
    parameters: [SkillNamePathParameter],
    responses: {
      200: { description: "User skill detail projection.", schema: GetSkillResponseSchema },
      413: {
        description: "Skill read budget exceeded; no truncated skill.",
        schema: ApiErrorResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/skills/import`,
    summary: "Import a zipped user skill.",
    tags: ["skills", "commands"],
    requestBody: ImportSkillZipBodySchema,
    responses: {
      200: {
        description: "Skill import command disposition.",
        schema: ImportSkillZipResponseSchema,
      },
    },
  },
  {
    method: "post",
    path: `${HOST_PROJECT_API_BASE_PATH}/skills/delete`,
    summary: "Delete a user skill.",
    tags: ["skills", "commands"],
    requestBody: DeleteSkillBodySchema,
    responses: {
      200: {
        description: "Skill delete command disposition.",
        schema: DeleteSkillResponseSchema,
      },
    },
  },
] satisfies readonly BrowserFacingOpenApiRoute[];
