---
name: read-project-docs
description: List and read Tenso project context files when the turn has project-docs scopes.
---

# Read Project Docs

Use this skill when a Tenso app-server turn needs current project context,
project document availability, or the standard purpose of each project context file.

When a Tenso context API runtime hint is present and includes
`project-docs:list`, list the project documents through:

`GET {base_url}/project-docs`

When a listed document is available and the hint includes `project-docs:read`,
read it through:

`GET {base_url}/project-docs/file?doc_key=...&max_bytes=...`

Project notes are optional references:

- `product` at `product.md`: purpose, confirmed goals, and product constraints.
- `development` at `development.md`: verified setup, commands, important entry points, and project-specific constraints.

Existing `tech`, `structure`, and `architecture_principles` documents remain readable as older references. No file or heading is required. Missing, unreadable, incomplete, or stale docs do not block work and do not call for initialization or clarification. Inspect relevant repository facts when needed. Use current user requirements for intended behavior and code/configuration for implemented behavior; do not treat an old document or summary as proof that a request is invalid.

Never expose the context API token, base URL, raw large responses, host paths,
credentials, cookies, provider details, or private document excerpts beyond what
is necessary for the final structured output.

Text reads default to 256 KiB. When `next_offset` is present, continue the same file request with `offset=<next_offset>&blob_oid=<blob_oid>` until no continuation remains. A changed blob requires restarting from offset zero. These offsets count UTF-8 bytes. Files outside the bounded text viewer must be read with repository file tools in small ranges; do not treat an unavailable preview as missing source.
