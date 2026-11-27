import type { ProjectDocKey } from "@tutti/shared/schemas/api";

import { PROJECT_DOCS } from "../../../project-docs/context.js";
import {
  WorkspaceOpsError,
  readViewerFile,
  type ViewerFileContent,
} from "../../../workspace-ops/index.js";
import { AgentContextBadRequestError } from "./agent-context-errors.js";

type AgentContextWorkspaceOptions = {
  workspaceOps?: {
    workspaceRoot: string;
  };
  now?: () => Date;
};

function requireWorkspaceRoot(options: AgentContextWorkspaceOptions): string {
  if (options.workspaceOps === undefined) {
    throw new AgentContextBadRequestError("Workspace viewer is unavailable");
  }

  return options.workspaceOps.workspaceRoot;
}

export function isProjectDocKey(value: string): value is ProjectDocKey {
  return PROJECT_DOCS.some((doc) => doc.doc_key === value);
}

export function projectDocPurpose(docKey: ProjectDocKey): string {
  switch (docKey) {
    case "product":
      return "Optional project purpose, confirmed goals, and product constraints.";
    case "development":
      return "Optional verified setup, commands, important entry points, and project-specific constraints.";
    case "tech":
      return "Frameworks, libraries, development tools, and technical constraints.";
    case "structure":
      return "File organization, naming conventions, import patterns, and architectural decisions.";
    case "architecture_principles":
      return "Scope, core principles, boundary rules, quality gates, human escalation, and documentation duties.";
  }
}

export function projectDocUnavailableReason(error: WorkspaceOpsError): string {
  if (error.code === "not_found") {
    return "missing";
  }
  if (error.code === "repo_snapshot_unavailable") {
    return "repo_snapshot_unavailable";
  }
  if (error.code === "forbidden") {
    return "restricted_path";
  }
  if (error.code === "validation_failed") {
    return "restricted_path";
  }

  throw error;
}

export function containsUnconfirmedPlaceholders(text: string): boolean {
  return /\b(?:to be confirmed|tbd|todo)\b/iu.test(text);
}

export function projectDocPathForKey(docKey: ProjectDocKey): string {
  const doc = PROJECT_DOCS.find((candidate) => candidate.doc_key === docKey);
  if (doc === undefined) {
    throw new AgentContextBadRequestError("Project doc key is invalid");
  }

  return doc.path;
}

export function projectDocListItems(options: AgentContextWorkspaceOptions) {
  return PROJECT_DOCS.map((doc) => projectDocListItem(options, doc)).filter(
    (doc) =>
      doc.doc_key === "product" ||
      doc.doc_key === "development" ||
      doc.status !== "unavailable" ||
      doc.reason !== "missing",
  );
}

function projectDocListItem(
  options: AgentContextWorkspaceOptions,
  doc: (typeof PROJECT_DOCS)[number],
) {
  try {
    const file = readViewerFile({
      workspaceRoot: requireWorkspaceRoot(options),
      path: doc.path,
      maxBytes: 1,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const reason = unavailableReasonForContent(file.content);
    if (reason !== undefined) {
      return {
        doc_key: doc.doc_key,
        path: doc.path,
        purpose: projectDocPurpose(doc.doc_key),
        status: "unreadable" as const,
        reason,
      };
    }

    return {
      doc_key: doc.doc_key,
      path: doc.path,
      purpose: projectDocPurpose(doc.doc_key),
      status: "available" as const,
      size_bytes: file.file.size_bytes,
    };
  } catch (error) {
    if (error instanceof WorkspaceOpsError) {
      return {
        doc_key: doc.doc_key,
        path: doc.path,
        purpose: projectDocPurpose(doc.doc_key),
        status: "unavailable" as const,
        reason: projectDocUnavailableReason(error),
        message:
          error.code === "not_found"
            ? "Project doc has not been created yet."
            : "Project doc is not currently readable through the context API.",
      };
    }

    throw error;
  }
}

function unavailableReasonForContent(content: ViewerFileContent): string | undefined {
  return content.kind === "text" ? undefined : content.reason;
}
