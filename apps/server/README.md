# Tenso Host and CLI

Tenso runs project work on your computer and connects it to the Tenso collaboration service.
Host supports macOS and Linux, with Node.js `>=24 <26`, npm 11 and Git.

Run `tenso --help` after installing a packaged CLI. In the source workspace, use
`npm run cli -- --help` from the root after `npm ci`.

Account and collaboration services are hosted separately and are not included in
this source distribution. Project files stay on the project computer; model calls
and collaboration require network access. Configure credentials through the product,
not in project files or environment variables.

Original code: Apache-2.0. See `LICENSE`, `NOTICE` and `THIRD-PARTY-NOTICES.md` in the
repository root or packaged CLI. Runtime prompt and skill templates under `prompts/`
are program inputs and are included in both source and package distributions.
