import type { MessageProjection } from "@tutti/shared/schemas/api";

export const COMMUNICATION_LANGUAGE_POLICY_VERSION = 1;

export type LanguagePreference = { locale: string; preference: "auto" | "fixed" };
export type LanguageDecision = LanguagePreference & {
  basis: "discussion" | "explicit" | "inherited" | "default";
  evidence_index: number | null;
};
export type LanguageEvidenceMessage = {
  role: "human" | "assistant" | "operator" | "system";
  text: string;
};

export function messageLanguageEvidence(message: MessageProjection): LanguageEvidenceMessage {
  const feedback = message.refs?.artifact_feedback;
  return {
    role:
      message.author.kind === "human"
        ? "human"
        : message.refs?.development_operator === true
          ? "operator"
          : "system",
    text:
      message.refs?.reference_file !== undefined
        ? ""
        : feedback === undefined
          ? message.body
          : [feedback.summary, ...feedback.annotations.map((entry) => entry.comment)]
              .filter(Boolean)
              .join("\n"),
  };
}
export type CommunicationLanguageContext = {
  policy_version: 1;
  scope: "scratchpad" | "reply" | "workflow" | "summary" | "documents";
  inherited: LanguagePreference | null;
  pinned: boolean;
  evidence: Array<{ role: "human" | "operator"; text: string }>;
};

const BASES = new Set(["discussion", "explicit", "inherited", "default"]);
const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2}|-\d{3})?$/u;

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<LanguagePreference>;
  if (entry.preference !== "auto" && entry.preference !== "fixed") return false;
  if (typeof entry.locale !== "string" || !LOCALE_PATTERN.test(entry.locale)) return false;
  try {
    return Intl.getCanonicalLocales(entry.locale)[0] === entry.locale && entry.locale !== "und";
  } catch {
    return false;
  }
}

export function isLanguageDecision(value: unknown): value is LanguageDecision {
  if (!isLanguagePreference(value)) return false;
  const entry = value as Partial<LanguageDecision>;
  return (
    BASES.has(entry.basis ?? "") &&
    (entry.evidence_index === null ||
      (Number.isSafeInteger(entry.evidence_index) && (entry.evidence_index ?? -1) >= 0)) &&
    Object.keys(value).every((key) =>
      ["locale", "preference", "basis", "evidence_index"].includes(key),
    )
  );
}

/** A language sample, not task context. The original message is never rewritten. */
export function authoredLanguageSample(text: string): string {
  const sample = text
    .replace(/```[^]*?```|~~~[^]*?~~~/gu, " ")
    .replace(/^(?: {0,3}>| {4}|\t).*$/gmu, " ")
    .replace(/`[^`]*`/gu, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+|@tenso\b/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return sample.length <= 800 ? sample : `${sample.slice(0, 398)} … ${sample.slice(-399)}`;
}

export function createLanguageContext(input: {
  scope: CommunicationLanguageContext["scope"];
  inherited?: LanguagePreference | null;
  pinned?: boolean;
  messages?: readonly LanguageEvidenceMessage[];
}): CommunicationLanguageContext {
  const evidence = (input.messages ?? []).flatMap((message) => {
    if (message.role !== "human" && message.role !== "operator") return [];
    const text = authoredLanguageSample(message.text);
    return /\p{L}/u.test(text) ? [{ role: message.role, text }] : [];
  });
  // Prefer humans. Operator-only tests can infer locally but cannot update project memory.
  const selected =
    input.scope !== "reply" && evidence.some((entry) => entry.role === "human")
      ? evidence.filter((entry) => entry.role === "human")
      : evidence;
  return {
    policy_version: COMMUNICATION_LANGUAGE_POLICY_VERSION,
    scope: input.scope,
    inherited:
      input.inherited == null
        ? null
        : { locale: input.inherited.locale, preference: input.inherited.preference },
    pinned: input.pinned ?? false,
    evidence: selected.slice(-12),
  };
}

export function languageDecisionMatchesContext(
  decision: unknown,
  context: CommunicationLanguageContext,
): decision is LanguageDecision {
  if (!isLanguageDecision(decision)) return false;
  if (decision.basis === "inherited") {
    return (
      decision.evidence_index === null &&
      decision.locale === context.inherited?.locale &&
      decision.preference === context.inherited.preference
    );
  }
  if (decision.basis === "default") {
    return (
      decision.evidence_index === null &&
      context.inherited === null &&
      decision.locale === "en" &&
      decision.preference === "auto"
    );
  }
  if (decision.evidence_index === null || !context.evidence[decision.evidence_index]) return false;
  if (context.scope === "summary" || context.scope === "documents") return false;
  if (decision.basis === "discussion") {
    return (
      !context.pinned && context.inherited?.preference !== "fixed" && decision.preference === "auto"
    );
  }
  return true;
}

export function languageDiagnosticFields(context: CommunicationLanguageContext) {
  return {
    language_policy_version: context.policy_version,
    language_scope: context.scope,
    language_locale: context.inherited?.locale ?? "undetermined",
    language_pinned: context.pinned,
    language_evidence_count: context.evidence.length,
  };
}

export type LanguageAwareOutput = { communication_language?: LanguageDecision };

export const LANGUAGE_DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["locale", "preference", "basis", "evidence_index"],
  properties: {
    locale: { type: "string", pattern: LOCALE_PATTERN.source },
    preference: { type: "string", enum: ["auto", "fixed"] },
    basis: { type: "string", enum: ["discussion", "explicit", "inherited", "default"] },
    evidence_index: { anyOf: [{ type: "integer", minimum: 0, maximum: 11 }, { type: "null" }] },
  },
} as const;
