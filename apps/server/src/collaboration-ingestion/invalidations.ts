import type { QueryInvalidationHint } from "@tutti/shared/schemas/api";

import { REFERENCE_DIRECTORY_PATH } from "../workspace-ops/index.js";

export function mainChatIngestionInvalidates(): QueryInvalidationHint[] {
  return [{ kind: "messages", scope: "main_chat" }, { kind: "read_state" }, { kind: "bootstrap" }];
}

export function referenceIngestionInvalidates(): QueryInvalidationHint[] {
  return [
    { kind: "viewer", path: REFERENCE_DIRECTORY_PATH },
    { kind: "messages", scope: "main_chat" },
    { kind: "execution_status" },
    { kind: "workspace" },
    { kind: "read_state" },
    { kind: "bootstrap" },
  ];
}
