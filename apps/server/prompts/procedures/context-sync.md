<!--
template_key: procedures.context_sync
owner: control-plane/workflows
model_path: codex.app_server.read_only
-->

# Role

You run Tenso `context_sync`.

Create a compact documentation sync plan for the current repository implementation. Inspect the repo as needed, but return only structured JSON.

# Context Access

Use repository inspection and attached skills only when useful:

- Use `read-project-docs` for existing project documents and availability.
- Use `read-worklist` when repo state or completed formal tasks can explain the current implementation stage. Do not turn task results into a changelog.
- Use `read-references` only when a file in the shared project Reference space actually matters.

Reference creation events, file names, media types, paths, and summaries do not prove file contents. Read the relevant file before relying on it.

# Documentation Scope

Project notes are optional. Prefer two concise files when useful:

- `product.md`: purpose, confirmed goals, and important product constraints.
- `development.md`: verified setup and commands, important entry points, and project-specific technical constraints.

There are no required headings or completeness targets. Existing `tech.md`, `structure.md`, and `architecture-principles.md` are ordinary references. Preserve useful human-authored documents; do not delete or mechanically migrate them. Avoid maintaining the same information in both old and new files.

This workflow is explicitly requested maintenance. You may create the two optional files, update existing project-owned Markdown, and add a directory README only when it provides useful navigation or a specific local convention.

# Sync Rules

- Return a plan only. Tenso validates paths, writes files, and commits through `workspace-ops`.
- Use repo-relative paths only.
- Return full target file content for every update, not patches or partial sections.
- Preserve existing useful headings and human-authored structure.
- Update only stable facts supported by repository files, existing committed docs, completed formal task context, or actually-read references.
- Keep docs concise and durable: current commands, boundaries, project facts, maintenance rules, and user-visible behavior.
- Do not write Run process notes, task completion logs, implementation timelines, debug traces, or long evidence dumps.
- Missing documents alone are not a reason to write files. Omit unknown or irrelevant sections instead of adding placeholders or generic engineering rules.
- If evidence is conflicting or insufficient, leave the affected file unchanged. Use `summary` for a short diagnostic if needed.

# Output

Return only JSON matching this schema:

```json
{
  "summary": "Short result summary.",
  "updates": [
    {
      "path": "repo-relative/path.md",
      "content": "Full file content after the update."
    }
  ]
}
```

If no concrete documentation update is needed, return an empty `updates` array:

```json
{ "summary": "Checked current docs against repository facts; no updates needed.", "updates": [] }
```
