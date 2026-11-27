import type {
  SendClarificationRoundMessagePayload,
  SendMainChatMessagePayload,
  UpdateProjectDescriptionPayload,
  UpdateProjectDisplayNamePayload,
} from "@tutti/shared/schemas/api";

import {
  ArtifactFeedbackValidationError,
  normalizeArtifactFeedbackCommand,
} from "../../../../artifact-feedback/index.js";

import { HostProjectBadRequestError, HostProjectValidationError } from "./errors.js";

export function requireValidMessageWindowRequest<
  T extends { before?: string; after?: string; around?: string },
>(query: T): T {
  if (query.before !== undefined && query.after !== undefined) {
    throw new HostProjectBadRequestError("before and after cursors cannot be used together");
  }
  if (query.around !== undefined && (query.before !== undefined || query.after !== undefined)) {
    throw new HostProjectBadRequestError("around cannot be used with before or after cursors");
  }

  return query;
}

export function requireValidSendMainChatPayload(
  payload: SendMainChatMessagePayload,
): SendMainChatMessagePayload {
  if ("artifact_feedback" in payload) {
    try {
      return { artifact_feedback: normalizeArtifactFeedbackCommand(payload.artifact_feedback) };
    } catch (error) {
      if (error instanceof ArtifactFeedbackValidationError) {
        throw new HostProjectValidationError(error.message);
      }
      throw error;
    }
  }
  if (payload.body.trim() === "") {
    throw new HostProjectValidationError("Message body cannot be empty");
  }
  if (payload.body.length > 8000) {
    throw new HostProjectValidationError("Message body cannot exceed 8000 characters");
  }

  return payload;
}

export function requireValidRoundMessagePayload(
  payload: SendClarificationRoundMessagePayload,
): SendClarificationRoundMessagePayload {
  if (payload.body.trim() === "") {
    throw new HostProjectValidationError("Clarification message body cannot be empty");
  }
  if (payload.body.length > 8000) {
    throw new HostProjectValidationError(
      "Clarification message body cannot exceed 8000 characters",
    );
  }

  return payload;
}

export function requireValidProjectDisplayNamePayload(
  payload: UpdateProjectDisplayNamePayload,
): UpdateProjectDisplayNamePayload {
  const displayName = payload.display_name.trim();
  if (displayName.length === 0) {
    throw new HostProjectValidationError("Project display name cannot be empty");
  }
  if (displayName.length > 80) {
    throw new HostProjectValidationError("Project display name cannot exceed 80 characters");
  }

  return { display_name: displayName };
}

export function requireValidProjectDescriptionPayload(
  payload: UpdateProjectDescriptionPayload,
): UpdateProjectDescriptionPayload {
  const description = payload.description.trim();
  if (description.length > 160) {
    throw new HostProjectValidationError("Project description cannot exceed 160 characters");
  }

  return { description };
}
