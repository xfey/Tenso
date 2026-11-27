# Third-party software in Tenso for macOS

Tenso aggregates separately licensed programs and libraries. Their licenses remain in force;
the Tenso application does not replace or restrict those rights.

- Node.js and npm: the runtime's `LICENSE` and package license files.
- Git 2.53.0: GNU GPL version 2; `Git-COPYING`. The archive includes the exact Git
  commit used by dugite-native, plus its build and packaging scripts.
- Git LFS: MIT; `Git-LFS-LICENSE`.
- Git Credential Manager: MIT; `Git-Credential-Manager-LICENSE` and the portable Git
  directory's `libexec/git-core/NOTICE`, including its runtime dependency notices.
- Sparkle: MIT; `Sparkle-LICENSE` in the application's Resources directory.
- sharp / libvips: `libvips-NOTICES` lists the licenses of the shared image library
  and its dependencies. The source archive includes the matching sources, patches
  and sharp-libvips build scripts.
- Codex and the remaining Host dependencies: their package license/notice files in
  `Contents/Resources/host/node_modules`.

`SOURCES.txt` beside this file in each application gives the versioned source archive
name and checksum. Development builds generate it under `apps/desktop/dist/shared/`.
If you redistribute a binary, provide its matching corresponding-source archive
beside the download, without an account. `index.json` inside the archive records
each upstream URL and SHA-256.
For Git, unpack the `dugite-native` archive, unpack the Git source under its `git/`
directory, and follow its macOS build scripts. For libvips, unpack the sharp-libvips
archive and use its macOS build instructions with the matching source archives and
patches recorded here.

The libvips shared library remains replaceable. You may modify or replace LGPL-covered
libraries and reverse engineer the combined application to debug those modifications.
No Tenso term restricts these rights. On a private copy of the app, replace the relevant
`host/node_modules/@img/sharp-libvips-darwin-*/lib/*.dylib`, then sign the modified library,
the bundled Node executable (retaining its JIT entitlement), and enclosing app with your
own signing identity. Modifying signed files invalidates the publisher's signature;
the publisher's private signing key is neither required nor distributed.

This archive is third-party corresponding source, not a claim that all Tenso services
are open source or that the application supports self-hosting.
