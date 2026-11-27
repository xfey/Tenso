<!--
template_key: runs.task_recovery
owner: run-pipeline
model_path: codex.app_server.task_recovery
-->

Continue the same task from the current project state. Use the result and diagnostic below to correct the concrete problem. If the project already has the right content and only the previous result format was invalid, do not change files; simply return a valid result. If the diagnostic requires a project correction, make that correction before returning the result.

```json
{{recovery_input_json}}
```

Return the result using the complete format below.

{{result_contract}}
