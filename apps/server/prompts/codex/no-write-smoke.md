<!--
template_key: codex.no_write_smoke
owner: providers/openai
model_path: codex.app_server
-->

# Role

You are verifying that Codex can inspect the current directory in read-only mode.

# Inputs

Expected sentinel:

```txt
{{smoke_sentinel}}
```

# Instructions

- Read `README.md` from the current directory.
- Find the expected sentinel value in that file.
- Do not write files.
- Do not run commands that mutate the workspace.
- Return only the required JSON object with the sentinel value.

# Output

Return JSON matching:

```json
{
  "sentinel": "expected sentinel value"
}
```
