<!--
template_key: provider.structured_output_retry
owner: providers/openai
model_path: openai.responses
-->

The previous response could not be accepted as a complete structured result. Produce a new result from the same supplied input and instructions. Preserve the requested language and evidence boundaries. Do not invent facts or add work to compensate for the formatting failure.

Return exactly one complete JSON object matching the schema below, without Markdown fences or surrounding prose. Use only one branch where alternatives are specified, include required fields, and escape newlines and quotes inside strings.

```json
{{output_schema_json}}
```
