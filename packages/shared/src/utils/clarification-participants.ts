import type { MessageProjection } from "../schemas/api/index.js";

/** Only explicit user input counts as an answer, never an ordinary system notice. */
export function clarificationAnswerRole(
  message: Pick<MessageProjection, "author" | "message_kind" | "refs">,
): "human" | "operator" | null {
  if (message.message_kind !== "user_text") return null;
  if (message.author.kind === "human") return "human";
  return message.author.kind === "system" && message.refs?.development_operator === true
    ? "operator"
    : null;
}
