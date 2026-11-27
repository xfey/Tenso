<!--
template_key: codex.structured_output_repair
owner: providers/openai
model_path: codex.app_server.read_only
-->

Your previous turn completed, but its final answer was not valid JSON matching the supplied output schema.

Return the same result again as one complete JSON object. Correct its JSON syntax and schema shape only. Preserve the previous answer, source limitations, decisions, task content, and any communication-language envelope. Keep the original answer language. Close every object and array. Do not include Markdown fences or explanatory text outside the JSON object.

This is an output-format correction, not another execution of the task. Use the result already in this conversation. Do not call tools, inspect files, browse, run commands, or change the project. Do not invent missing facts or expand the requested work.

Use this exact output schema. Return one branch only where alternatives are specified; include required fields and do not add fields. Escape newlines and quotes inside JSON strings. If the previous answer was truncated, use only conclusions already supported by the conversation.

```json
{{output_schema_json}}
```
