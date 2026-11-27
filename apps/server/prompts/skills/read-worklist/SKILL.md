---
name: read-worklist
description: Read Tenso Worklist and task detail context when the turn has worklist/task read scopes.
---

# Read Worklist

Use this skill when a Tenso app-server turn needs formal task context.

When a Tenso context API runtime hint is present and includes `worklist:read`, read the formal Worklist through:

`GET {base_url}/worklist?limit=...`

When the Worklist response identifies a task that needs deeper context, and the hint includes `task:read`, read that task through:

`GET {base_url}/tasks/{task_id}`

Prefer task detail over broad Worklist pages when the prompt already names the current task. Treat Worklist and task detail as formal scope. Do not let main chat, Scratchpad, or reference material silently change a task contract.

Do not call write APIs, request interactive approval, expose the token or base URL, copy raw large responses, leak host paths, or bypass Tenso checks, command policy, promotion, redaction, or workspace path policy.
