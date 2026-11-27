export type SkillServiceErrorCode =
  | "skill_state_changed"
  | "skill_locally_modified"
  | "skill_catalog_changed"
  | "invalid_skill_name"
  | "skill_not_found"
  | "invalid_zip"
  | "validation_failed"
  | "read_limit_exceeded"
  | "filesystem_error";

export class SkillServiceError extends Error {
  constructor(
    readonly code: SkillServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SkillServiceError";
  }
}
