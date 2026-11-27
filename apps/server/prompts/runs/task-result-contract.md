<!--
template_key: runs.task_result_contract
owner: run-pipeline
model_path: codex.app_server.structured_output
-->

Return one JSON object whose only root field is `result`. `result` must contain exactly one of these branches:

- `completed`: use when the requested implementation or repository-changing work is complete.
- `completed_no_repo_changes`: use only when the task is complete and its contract did not require repository file changes.
- `needs_human`: use only when progress requires a human to interpret intent, choose between incompatible requirements or source facts, supply required non-secret context, relax an explicit constraint, or accept a material risk or external effect.
- `failed`: use when no usable result can be produced and no human decision can unblock it.

`summary` is a concise result note for project members: what changed, what was found, or why work cannot continue. Do not narrate process or include checks, documentation status, acceptance status, changed paths, secrets, host paths, raw logs, or provider output.

Completed branches also require `user_note_candidate`. Use a short distinct sentence only when the final card should tell members a conclusion or generated file name directly; otherwise use `null`. Do not repeat `summary` or include file paths.

Valid examples:

```json
{
  "result": {
    "completed": {
      "summary": "The requested UI state is implemented and the related usage notes are current.",
      "user_note_candidate": "The updated comparison file is ready to review."
    }
  }
}
```

```json
{
  "result": {
    "completed_no_repo_changes": {
      "summary": "The requested review is complete and did not require repository changes.",
      "user_note_candidate": null
    }
  }
}
```

```json
{
  "result": {
    "needs_human": {
      "title": "Choose data source",
      "summary": "The task requires a product decision before implementation can continue.",
      "request": "Should the first version use live API data or a local fixture?"
    }
  }
}
```

```json
{
  "result": {
    "failed": {
      "summary": "The current repository state prevents a coherent implementation."
    }
  }
}
```

All fields shown for the chosen branch are required. Do not add other branches or fields. Tenso derives checks, documentation status, changed paths, and acceptance state from the project; do not report them here. Never ask for secrets or credentials.
