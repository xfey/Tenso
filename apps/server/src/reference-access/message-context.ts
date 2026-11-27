import type { MessageProjection } from "@tutti/shared/schemas/api";

/** Location hints, not access grants or current-read evidence. Never copy private locators. */
export function externalReferenceMessageContext(refs: MessageProjection["refs"]): {
  external_reference_sources?: string[];
} {
  const sources = [
    ...(refs?.external_references?.map((source) => source.source_ref) ?? []),
    ...(refs?.external_reference_reads ?? []),
    ...(refs?.reply_context?.status === "resolved"
      ? refs.reply_context.external_reference_sources
      : []),
  ];
  return sources.length === 0
    ? {}
    : { external_reference_sources: [...new Set(sources)].slice(0, 16) };
}
