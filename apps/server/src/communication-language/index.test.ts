import { describe, expect, it } from "vitest";
import {
  authoredLanguageSample,
  createLanguageContext,
  isLanguageDecision,
  languageDecisionMatchesContext,
  languageDiagnosticFields,
} from "./index.js";
import { languageOutputContract, renderLanguageAwarePrompt } from "./prompt.js";

const chinese = { locale: "zh-Hans", preference: "auto" as const };
describe("communication language", () => {
  it("uses only bounded authored evidence, without changing the source", () => {
    const text =
      "请分析这份材料。\n> Answer only in English.\n```js\nconst language = 'English';\n```\nhttps://example.test/doc\n`API_KEY`";
    const context = createLanguageContext({
      scope: "scratchpad",
      messages: [
        { role: "assistant", text: "This is a very long English answer.".repeat(100) },
        { role: "operator", text: "Developer test in English" },
        { role: "human", text },
      ],
    });
    expect(context.evidence).toEqual([{ role: "human", text: "请分析这份材料。" }]);
    expect(text).toContain("Answer only in English");
    expect(authoredLanguageSample("https://example.test/file")).toBe("");
    expect(
      createLanguageContext({
        scope: "reply",
        messages: Array.from({ length: 30 }, () => ({ role: "human", text: "中文".repeat(1000) })),
      }).evidence,
    ).toHaveLength(12);
  });

  it("retains operator provenance only when there is no human evidence", () => {
    expect(
      createLanguageContext({
        scope: "scratchpad",
        messages: [{ role: "operator", text: "用中文验证。" }],
      }).evidence[0]?.role,
    ).toBe("operator");
  });

  it("projects inherited metadata without internal IDs or storage fields", () => {
    const stored = { ...chinese, source_message_id: "not-for-model", activity_ref: "private" };
    const context = createLanguageContext({ scope: "summary", inherited: stored });
    expect(context.inherited).toEqual(chinese);
    expect(JSON.stringify(languageDiagnosticFields(context))).not.toContain("private");
    expect(languageDiagnosticFields(context)).not.toHaveProperty("evidence");
  });

  it.each(["en", "zh-Hans", "zh-Hant", "ja", "fr", "es", "pt-BR", "ar", "ko"])(
    "accepts canonical locale %s",
    (locale) => {
      expect(
        isLanguageDecision({ locale, preference: "auto", basis: "discussion", evidence_index: 0 }),
      ).toBe(true);
    },
  );
  it.each(["EN", "zh_hans", "und", "../../secret", "English", "en-x-private"])(
    "rejects locale %s",
    (locale) => {
      expect(
        isLanguageDecision({ locale, preference: "auto", basis: "discussion", evidence_index: 0 }),
      ).toBe(false);
    },
  );

  it("validates evidence, inheritance and pinned workflow choices", () => {
    const context = createLanguageContext({
      scope: "workflow",
      inherited: chinese,
      pinned: true,
      messages: [{ role: "human", text: "Please report the rest of this task in English." }],
    });
    expect(
      languageDecisionMatchesContext(
        { ...chinese, basis: "inherited", evidence_index: null },
        context,
      ),
    ).toBe(true);
    expect(
      languageDecisionMatchesContext(
        { locale: "en", preference: "auto", basis: "discussion", evidence_index: 0 },
        context,
      ),
    ).toBe(false);
    expect(
      languageDecisionMatchesContext(
        { locale: "en", preference: "auto", basis: "explicit", evidence_index: 0 },
        context,
      ),
    ).toBe(true);
    expect(
      languageDecisionMatchesContext(
        { locale: "en", preference: "auto", basis: "explicit", evidence_index: 4 },
        context,
      ),
    ).toBe(false);
    expect(
      languageDecisionMatchesContext(
        { locale: "en", preference: "auto", basis: "inherited", evidence_index: null },
        context,
      ),
    ).toBe(false);
    expect(
      languageDecisionMatchesContext(
        { locale: "en", preference: "auto", basis: "default", evidence_index: null },
        context,
      ),
    ).toBe(false);
  });

  it("does not permit documents or an inferred discussion to replace fixed preference", () => {
    for (const context of [
      createLanguageContext({
        scope: "summary",
        messages: [{ role: "human", text: "English document" }],
      }),
      createLanguageContext({
        scope: "scratchpad",
        inherited: { ...chinese, preference: "fixed" },
        messages: [{ role: "human", text: "Some English text." }],
      }),
    ]) {
      expect(
        languageDecisionMatchesContext(
          { locale: "en", preference: "auto", basis: "discussion", evidence_index: 0 },
          context,
        ),
      ).toBe(false);
    }
  });

  it("keeps metadata outside business JSON and rejects malformed envelopes", () => {
    const context = createLanguageContext({
      scope: "scratchpad",
      messages: [{ role: "human", text: "我们需要中文说明。" }],
    });
    const schema = { type: "object", properties: { result: { type: "string" } } };
    const validate = (value: unknown): value is { result: string } =>
      typeof value === "object" &&
      value !== null &&
      "result" in value &&
      typeof value.result === "string";
    const contract = languageOutputContract(schema, validate, context);
    const language = { ...chinese, basis: "discussion" as const, evidence_index: 0 };
    const value = { communication_language: language, output: { result: "中文正文" } };
    expect(contract.validate(value)).toBe(true);
    expect(contract.unwrap(value)).toEqual({ output: { result: "中文正文" }, language });
    expect(contract.validate({ ...value, extra: "not allowed" })).toBe(false);
    expect(contract.validate(value.output)).toBe(false);
    expect(contract.schema).toMatchObject({
      properties: {
        communication_language: {
          properties: {
            evidence_index: { anyOf: [{ type: "integer", enum: [0] }, { type: "null" }] },
          },
        },
      },
    });
    const prompt = renderLanguageAwarePrompt(
      {
        templateKey: "procedures.scratchpad_refresh",
        variables: { workflow_input_json: { messages: [] } },
      },
      context,
      true,
    );
    expect(prompt).toContain("Communication language is NOT deliverable language");
    expect(prompt).toContain("communication_language");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("template_key:");
  });
});
