---
name: read-scratchpad
description: Read the current Tenso Scratchpad when the turn has scratchpad:read scope.
---

# Read Scratchpad

Use this skill when a Tenso app-server turn needs the current project consensus, open questions, or task-impacting notes before taskization.

When a Tenso context API runtime hint is present and includes `scratchpad:read`, read the Scratchpad through:

`GET {base_url}/scratchpad`

Treat the Scratchpad as a pre-Worklist planning buffer. It can explain current discussion consensus, but it does not replace formal Worklist tasks or a frozen task contract.

Keep any use of Scratchpad context narrow and cite only concise facts. Never expose the context API token, base URL, raw response body, host paths, credentials, cookies, or provider details.
