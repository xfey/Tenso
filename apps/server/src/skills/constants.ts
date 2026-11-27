import { MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES } from "@tutti/shared/schemas/api";

export const USER_SKILLS_DIRECTORY_NAME = "skills" as const;
export const SKILL_MD_FILE_NAME = "SKILL.md" as const;
export const MAX_SKILL_ZIP_BYTES = MAX_SKILL_ZIP_STAGED_UPLOAD_BYTES;
export const MAX_SKILL_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_SKILL_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_SKILL_FILE_COUNT = 1_000;
export const MAX_SKILL_DIRECTORY_DEPTH = 24;

// Browser preview budgets are independent of the full skill used by the runtime.
export const MAX_SKILL_PREVIEW_BYTES = 200 * 1024;
export const MAX_SKILL_PREVIEW_METADATA_BYTES = 32 * 1024;
export const MAX_SKILL_PREVIEW_SCAN_ENTRIES = 512;
export const MAX_SKILL_PREVIEW_ITEMS = 256;
export const MAX_SKILL_PREVIEW_LIST_BYTES = 512 * 1024;
