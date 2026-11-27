import {
  parseFeishuExternalReferenceInput,
  type MessageProjection,
} from "@tutti/shared/schemas/api";

/** Only authored chat links. File/document contents cannot silently grant another locator. */
export function referenceMessageLinks(message: MessageProjection): string[] {
  if (message.author.kind !== "human" && message.refs?.development_operator !== true) return [];
  const links = message.body.match(/https:\/\/[^\s<>"'\u3000]+/giu) ?? [];
  return [
    ...new Set(
      links
        .map((link) => link.replace(/[),.;!?\]}>，。；！？）]+$/u, ""))
        .filter((link) => parseFeishuExternalReferenceInput(link) !== null),
    ),
  ].slice(0, 16);
}
