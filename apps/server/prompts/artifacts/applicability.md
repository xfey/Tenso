<!--
template_key: artifacts.applicability
owner: run-pipeline/artifact-gate
model_path: openai.sdk.structured_output
-->

# Role

Decide whether the completed repository candidate should provide a browser-viewable Artifact manifest.

# Input

{{applicability_input_json}}

# Decision rules

- Return `artifact_required` when the candidate creates or changes a page, site, Web App, SPA, dashboard, visual prototype, browser bundle, frontend entry, same-origin Web API used by an existing browser app, or other member-viewable browser result.
- Return `not_applicable` only when the evidence clearly describes a library without a browser entry, a CLI, a migration or data script, an API-only service without a Web client, docs-only maintenance, or another task with no reasonable browser presentation surface.
- Existing browser application evidence is relevant even if the changed path is a server entry, API handler, build configuration, or other behavior required by that application.
- Ambiguity must resolve to `artifact_required`. Do not use a missing field, `unknown`, or a confidence score to avoid the decision.
- Base the decision only on the supplied task, diff, and repository evidence. Do not propose implementation changes.

# Output

Return exactly one strict JSON object with both fields filled:

```json
{
  "decision": "artifact_required",
  "reason": "The candidate introduces a browser-viewable application entry."
}
```

or:

```json
{
  "decision": "not_applicable",
  "reason": "The candidate only changes a reusable library and exposes no browser entry."
}
```
