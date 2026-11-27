<!--
template_key: communication_language_result
owner: communication-language
-->

## Language result envelope

The following workflow's entire business JSON belongs under `output`. Return exactly two
root fields: `communication_language` and `output`. Its examples describe `output`, not the
outer envelope. Do not put language metadata in summaries, answers, task scope or file content.

`communication_language` has exactly four required fields:

- `locale`: the canonical locale used for the human-facing prose.
- `preference`: `auto` or `fixed`. Preserve inherited preference unless an explicit request
  changes it. Automatic inference uses `auto`.
- `basis`: `discussion` for reliable authored-language inference; `explicit` for an explicit
  applicable language request; `inherited` for preserving the context choice; `default` for
  the no-evidence, no-inherited-language English fallback.
- `evidence_index`: the zero-based index of the relevant evidence for `discussion` / `explicit`;
  copy its displayed `evidence_index` from the language context's `evidence` array above.
  Never use the position in business `messages`, `source_messages`, or clarification answers.
  With one evidence item the only valid index is `0`, not `1`. Otherwise use `null`.
  `inherited` must copy both locale and preference; `default` is `en` / `auto`.

Pinned workflow language cannot change through `discussion`; only an explicit request in
sealed answers can change it. A fixed project preference cannot change through `discussion`.
