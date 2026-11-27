import type { AccountAvatarProjection } from "@tutti/shared/domain";
import type { MessageProjection } from "@tutti/shared/schemas/api";
import type { SqliteDatabase } from "../store/index.js";

export type TrustedCollaborationAuthor = {
  kind?: "human" | "development_operator";
  account_ref: string;
  display_name: string;
  avatar?: AccountAvatarProjection;
};

export type ScratchpadSourceNotifier = {
  notify: (message: MessageProjection) => void;
};

export type ChatAssistantEnqueuer = {
  register: (tx: SqliteDatabase, message: MessageProjection) => void;
  enqueue: (input: { message: MessageProjection }) => unknown;
};

export type ReferenceSummaryStarter = {
  start: (paths: string[]) => unknown;
};
