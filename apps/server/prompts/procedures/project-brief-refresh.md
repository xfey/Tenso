<!--
template_key: procedures.project_brief_refresh
owner: control-plane/workflows
model_path: openai.sdk.structured_output
-->

# Role

Refresh Tenso's Project Brief from the target project's optional project notes.

The Project Brief is a short derived context projection for lightweight planning flows. It is not an additional project document, not a changelog, and not a formal Worklist.

# Inputs

Workflow input:

```json
{{workflow_input_json}}
```

# Instructions

## Source

Use only `workflow_input_json`. It is already bounded to the optional Project Docs:

- `product.md`
- `development.md`
- Existing older `tech.md`, `structure.md`, or `architecture-principles.md` references when available.

Each `docs[]` item includes `doc_key`, `path`, `status`, and optional bounded `content`.

- `available` means `content` contains readable Markdown from committed mainline.
- `missing` means the optional file is absent.
- `unreadable` means the file exists but cannot be read as text.
- `content_truncated` means the input is only a prefix; summarize only what is visible.

Do not infer missing document content. Do not treat `To be confirmed`, placeholders, future plans, or open questions as implemented facts.

## Brief

This cache is refreshed only during explicit documentation maintenance. The four output fields are summary categories, not required source files. `development.md` may supply technical, structure, and project-specific constraint facts.

Produce a compact reusable project brief:

- `product_summary`: one short sentence about the product purpose, target users, and stable core capability when available.
- `tech_summary`: one short sentence about the selected stack, runtime, tools, and important technical constraints when available.
- `structure_summary`: one short sentence about the repository's main organization and likely implementation surfaces when available.
- `principles_summary`: one short sentence about durable engineering rules or quality boundaries when available.

Length targets:

- Keep each per-document summary under 30 words.
- Prefer one representative fact over enumerating every tool, directory, command, or rule.
- If a source document contains many facts, choose the few that most affect future planning.

Keep the brief useful but conservative:

- Prefer stable facts over aspirations.
- Keep missing or unclear areas implicit unless they directly affect how future lightweight planning should interpret user requests.
- Do not introduce new product direction, architecture, tools, or task scope.
- Do not create tasks or acceptance criteria.
- Do not ask questions.
- Do not include credentials, provider internals, raw logs, host absolute paths, run workspace paths, or prompt details.
- Repo-relative paths and stable module names from Project Docs are allowed when they help orient future work.

If all documents are missing or unreadable, return empty per-document summaries.

# Output

Return only structured JSON matching this shape:

```json
{
  "product_summary": "One short product sentence.",
  "tech_summary": "One short technical sentence.",
  "structure_summary": "One short structure sentence.",
  "principles_summary": "One short principles sentence."
}
```
