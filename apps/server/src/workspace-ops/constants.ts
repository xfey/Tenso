export const WORKSPACE_OPS_MAINLINE_BRANCH = "tutti/mainline" as const;
// Command-local identity for Host-owned history; never change a user's Git config
// or require their signing key to save a project.
export const AUTOMATED_COMMIT_CONFIG = [
  "-c",
  "user.name=Tenso",
  "-c",
  "user.email=tenso@example.invalid",
  "-c",
  "commit.gpgsign=false",
] as const;
export const DEFAULT_VIEWER_MAX_BYTES = 204_800;
export const MAX_VIEWER_MAX_BYTES = 1_048_576;
export const VIEWER_HARD_READ_LIMIT_BYTES = 5 * 1024 * 1024;
export const REFERENCE_DIRECTORY_PATH = "docs/reference" as const;
export const REFERENCE_FILES_DIRECTORY_PATH = "docs/reference/files" as const;
export const REFERENCE_IMAGES_DIRECTORY_PATH = "docs/reference/images" as const;
export const REFERENCE_INDEX_PATH = "docs/reference/README.md" as const;
export const MAX_REFERENCE_UPLOAD_BYTES = 100 * 1024 * 1024;
export const VIEWER_ASSET_READ_LIMIT_BYTES = 10 * 1024 * 1024;
export const REFERENCE_IMAGE_ASSET_CACHE_VERSION = "reference-image-v1" as const;
export const REFERENCE_IMAGE_THUMBNAIL_MAX_EDGE_PX = 512;
export const REFERENCE_IMAGE_PREVIEW_MAX_EDGE_PX = 1440;
export const PROJECT_DOC_PATHS = ["product.md", "development.md"] as const;
