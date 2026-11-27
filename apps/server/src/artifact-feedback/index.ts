import { Value } from "@sinclair/typebox/value";

import {
  ARTIFACT_FEEDBACK_MAX_AUTHORED_TEXT_LENGTH,
  ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES,
  ArtifactFeedbackCommandSchema,
  type ArtifactFeedbackCommand,
  type ArtifactFeedbackRef,
  type ArtifactSemanticSnapshot,
} from "@tutti/shared/schemas/api";
import { redactText, redactValue } from "@tutti/shared/utils";

export class ArtifactFeedbackValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactFeedbackValidationError";
  }
}

function normalizedLine(value: string): string {
  return value.trim().replace(/\s+/gu, " ");
}

function validateDocumentUrl(value: string): string {
  const normalized = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(normalized, "https://artifact.invalid");
  } catch {
    throw new ArtifactFeedbackValidationError("Artifact feedback page URL is invalid");
  }
  if (parsed.origin !== "https://artifact.invalid" || !normalized.startsWith("/")) {
    throw new ArtifactFeedbackValidationError("Artifact feedback page URL must be relative");
  }
  if (redactText(normalized) !== normalized) {
    throw new ArtifactFeedbackValidationError(
      "Artifact feedback page URL contains restricted data",
    );
  }
  return normalized;
}

export function normalizeArtifactFeedbackCommand(
  input: ArtifactFeedbackCommand,
): ArtifactFeedbackCommand {
  for (const annotation of input.annotations) {
    validateDocumentUrl(annotation.document_url);
  }
  const redacted = redactValue(input);
  if (!Value.Check(ArtifactFeedbackCommandSchema, redacted)) {
    throw new ArtifactFeedbackValidationError("Artifact feedback payload is invalid");
  }
  const candidate = redacted;
  const summary = candidate.summary === undefined ? undefined : normalizedLine(candidate.summary);
  if (candidate.summary !== undefined && summary === "") {
    throw new ArtifactFeedbackValidationError("Artifact feedback summary cannot be empty");
  }
  const annotations = candidate.annotations.map((annotation) => {
    const comment = annotation.comment.trim();
    if (comment === "") {
      throw new ArtifactFeedbackValidationError("Artifact feedback comment cannot be empty");
    }
    return {
      document_url: validateDocumentUrl(annotation.document_url),
      comment,
      target: annotation.target,
    };
  });
  const authoredLength =
    (summary?.length ?? 0) + annotations.reduce((total, item) => total + item.comment.length, 0);
  if (authoredLength > ARTIFACT_FEEDBACK_MAX_AUTHORED_TEXT_LENGTH) {
    throw new ArtifactFeedbackValidationError(
      `Artifact feedback text cannot exceed ${ARTIFACT_FEEDBACK_MAX_AUTHORED_TEXT_LENGTH} characters`,
    );
  }
  const normalized: ArtifactFeedbackCommand = {
    expected_preview_generation: candidate.expected_preview_generation.trim(),
    ...(summary === undefined ? {} : { summary }),
    annotations,
  };
  if (
    normalized.expected_preview_generation === "" ||
    Buffer.byteLength(JSON.stringify(normalized), "utf8") > ARTIFACT_FEEDBACK_MAX_SERIALIZED_BYTES
  ) {
    throw new ArtifactFeedbackValidationError("Artifact feedback payload is too large");
  }
  return normalized;
}

function boundedMiddle(value: string, maxLength: number): string {
  const normalized = normalizedLine(value);
  if (normalized.length <= maxLength) {
    return normalized;
  }
  if (maxLength < 8) {
    return normalized.slice(0, maxLength);
  }
  const head = Math.ceil((maxLength - 1) / 2);
  const tail = Math.floor((maxLength - 1) / 2);
  return `${normalized.slice(0, head)}…${normalized.slice(-tail)}`;
}

export function describeArtifactTarget(snapshot: ArtifactSemanticSnapshot): string {
  const kind = snapshot.role ?? snapshot.tag_name;
  const name = snapshot.accessible_name ?? snapshot.text_excerpt;
  const direct = name === undefined ? kind : `${kind} “${boundedMiddle(name, 140)}”`;
  const context = snapshot.context[0];
  if (context === undefined) {
    return direct;
  }
  const contextKind = context.role ?? context.tag_name;
  const contextName = context.accessible_name;
  return contextName === undefined
    ? `${direct}, inside ${contextKind}`
    : `${direct}, inside ${contextKind} “${boundedMiddle(contextName, 100)}”`;
}

function describeArtifactState(snapshot: ArtifactSemanticSnapshot): string | undefined {
  if (snapshot.state === undefined) {
    return undefined;
  }
  const labels = Object.entries(snapshot.state).map(([key, value]) => `${key}=${String(value)}`);
  return labels.length === 0 ? undefined : labels.join(", ");
}

function buildMessageBody(ref: ArtifactFeedbackRef): string {
  const summary = ref.summary;
  const lines = [`Artifact feedback: ${normalizedLine(ref.artifact_title)}`];
  if (summary !== undefined) {
    lines.push(`Overall: ${summary}`);
  }
  for (const [index, annotation] of ref.annotations.entries()) {
    lines.push(
      "",
      `${index + 1}. Feedback: ${normalizedLine(annotation.comment)}`,
      `   Target: ${boundedMiddle(describeArtifactTarget(annotation.target.snapshot), 220)}`,
      `   Page: ${boundedMiddle(annotation.document_url, 160)}`,
    );
    const state = describeArtifactState(annotation.target.snapshot);
    if (state !== undefined) {
      lines.push(`   State: ${boundedMiddle(state, 100)}`);
    }
  }
  return lines.join("\n");
}

export function createArtifactFeedbackMessage(options: {
  artifactTitle: string;
  feedback: ArtifactFeedbackCommand;
}): { body: string; ref: ArtifactFeedbackRef } {
  const ref: ArtifactFeedbackRef = {
    kind: "artifact_feedback",
    version: 1,
    preview_generation: options.feedback.expected_preview_generation,
    artifact_title: options.artifactTitle,
    inspector_version: 1,
    ...(options.feedback.summary === undefined ? {} : { summary: options.feedback.summary }),
    annotations: options.feedback.annotations,
  };
  return { body: buildMessageBody(ref), ref };
}

function semanticModelText(snapshot: ArtifactSemanticSnapshot, maxLength: number): string {
  const fields: string[] = [
    `Target: ${snapshot.element_kind}/${snapshot.tag_name}${
      snapshot.role === undefined ? "" : ` role=${snapshot.role}`
    }${
      snapshot.accessible_name === undefined
        ? ""
        : ` name=“${normalizedLine(snapshot.accessible_name)}”`
    }`,
  ];
  if (snapshot.text_excerpt !== undefined) {
    fields.push(`Text: ${normalizedLine(snapshot.text_excerpt)}`);
  }
  if (snapshot.context.length > 0) {
    fields.push(
      `Context: ${snapshot.context
        .map(
          (item) =>
            [item.role ?? item.tag_name, item.accessible_name].filter(Boolean).join(" “") +
            (item.accessible_name === undefined ? "" : "”"),
        )
        .join(" > ")}`,
    );
  }
  const state = describeArtifactState(snapshot);
  if (state !== undefined) {
    fields.push(`State: ${state}`);
  }
  const perField = Math.max(16, Math.floor(maxLength / fields.length));
  return fields.map((field) => boundedMiddle(field, perField)).join("; ");
}

export function formatArtifactFeedbackForModel(
  ref: ArtifactFeedbackRef,
  options: { maxChars?: number } = {},
): string {
  if (options.maxChars === undefined) {
    return [
      `Artifact feedback: ${normalizedLine(ref.artifact_title)}`,
      ...(ref.summary === undefined ? [] : [`Overall: ${ref.summary}`]),
      ...ref.annotations.map((annotation, index) =>
        `${index + 1}. ${annotation.document_url} | ${semanticModelText(annotation.target.snapshot, 16_000)} | Feedback: ${annotation.comment}`),
    ].join("\n");
  }
  const maxChars = Math.max(800, options.maxChars ?? 2_000);
  const header = `Artifact feedback: ${boundedMiddle(ref.artifact_title, 120)}`;
  const overall =
    ref.summary === undefined
      ? undefined
      : `Overall: ${boundedMiddle(ref.summary, Math.min(320, Math.floor(maxChars * 0.16)))}`;
  const fixedLength = header.length + (overall?.length ?? 0) + 2;
  const perAnnotation = Math.max(
    80,
    Math.floor((maxChars - fixedLength - ref.annotations.length * 2) / ref.annotations.length),
  );
  const annotations = ref.annotations.map((annotation, index) => {
    const routeBudget = Math.max(24, Math.floor(perAnnotation * 0.18));
    const semanticBudget = Math.max(36, Math.floor(perAnnotation * 0.42));
    const prefix = `${index + 1}. ${boundedMiddle(annotation.document_url, routeBudget)} | `;
    const semantic = semanticModelText(annotation.target.snapshot, semanticBudget);
    const commentBudget = Math.max(24, perAnnotation - prefix.length - semantic.length - 13);
    return `${prefix}${semantic} | Feedback: ${boundedMiddle(annotation.comment, commentBudget)}`;
  });
  return [header, ...(overall === undefined ? [] : [overall]), ...annotations].join("\n");
}
