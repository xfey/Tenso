import {
  renderPromptTemplate,
  type RenderPromptTemplateOptions,
} from "../prompt-templates/index.js";
import {
  LANGUAGE_DECISION_SCHEMA,
  languageDecisionMatchesContext,
  type CommunicationLanguageContext,
  type LanguageDecision,
} from "./index.js";

export function renderLanguageAwarePrompt(
  options: RenderPromptTemplateOptions,
  language: CommunicationLanguageContext | undefined,
  reportLanguage = false,
): string {
  const prompt = renderPromptTemplate(options);
  if (language === undefined) return prompt;
  const policy = renderPromptTemplate({
    templateKey: "communication_language",
    ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
    variables: {
      language_context_json: {
        ...language,
        evidence: language.evidence.map((entry, evidence_index) => ({ evidence_index, ...entry })),
      },
      language_output_contract: reportLanguage
        ? renderPromptTemplate({
            templateKey: "communication_language_result",
            ...(options.promptsRoot === undefined ? {} : { promptsRoot: options.promptsRoot }),
          })
        : "",
    },
  });
  return `${policy}\n\n${prompt}`;
}

type ObjectSchema = { [key: string]: unknown };
export function languageOutputContract<T>(
  schema: ObjectSchema,
  validate: (value: unknown) => value is T,
  context: CommunicationLanguageContext | undefined,
) {
  return {
    schema:
      context === undefined
        ? schema
        : {
            type: "object",
            additionalProperties: false,
            required: ["communication_language", "output"],
            properties: {
              communication_language: {
                ...LANGUAGE_DECISION_SCHEMA,
                properties: {
                  ...LANGUAGE_DECISION_SCHEMA.properties,
                  evidence_index:
                    context.evidence.length === 0
                      ? { type: "null" }
                      : {
                          anyOf: [
                            {
                              type: "integer",
                              enum: context.evidence.map((_entry, index) => index),
                            },
                            { type: "null" },
                          ],
                        },
                },
              },
              output: schema,
            },
          },
    validate: (
      value: unknown,
    ): value is T | { communication_language: LanguageDecision; output: T } => {
      if (context === undefined) return validate(value);
      if (typeof value !== "object" || value === null) return false;
      const candidate = value as { communication_language?: unknown; output?: unknown };
      return (
        Object.keys(candidate).length === 2 &&
        languageDecisionMatchesContext(candidate.communication_language, context) &&
        validate(candidate.output)
      );
    },
    unwrap: (
      value: T | { communication_language: LanguageDecision; output: T },
    ): {
      output: T;
      language?: LanguageDecision;
    } =>
      context === undefined
        ? { output: value as T }
        : {
            output: (value as { output: T }).output,
            language: (value as { communication_language: LanguageDecision })
              .communication_language,
          },
  };
}
