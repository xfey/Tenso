# Third-party notices

The root Apache-2.0 license applies to Tenso's original work. It does not replace
the licenses of the materials below or of installed dependencies.

| Material | License and provenance |
| --- | --- |
| Manrope font | SIL Open Font License 1.1; [license](third-party/Manrope-OFL.txt), with original copyright notices. |
| Newsreader font | SIL Open Font License 1.1; [license](third-party/Newsreader-OFL.txt), with original copyright notices. |
| Homepage avatars | Remixes of “Dylan! The Avatar Generator” by Natalia Spivak, generated with DiceBear; [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Original artwork](https://www.figma.com/community/file/1356575240759683500). Attribution and license metadata are also retained in each `avatar-*.svg`. |
| Anthropic skills | Apache-2.0; [license](third-party/Anthropic-skills-LICENSE.txt). Each bundled skill archive retains its upstream license and `TENSO-SOURCE.json`. |
| GitHub community skills | MIT; [license](third-party/GitHub-skills-LICENSE.txt). Each bundled skill archive retains its upstream license and `TENSO-SOURCE.json`. |
| Musical score data | Mutopia public-domain editions and OpenScore CC0 editions. Exact source URLs, selections, licenses and checksums are retained in each `packages/ui/src/data/scores/*.json` and in the score importer. |
| Feishu name and mark | Used to identify an integration. The mark belongs to its respective owner; no trademark rights are granted by Tenso's license. |
| Paintings in the [demo screenshot](assets/tenso-demo.jpg) | Claude Monet: [Low Tide at Pourville, near Dieppe](https://clevelandart.org/art/1947.196) (Cleveland Museum of Art, CC0); [The Japanese Footbridge](https://www.nga.gov/collection/art-object-page.74796.html) and [Palazzo da Mula, Venice](https://www.nga.gov/collection/art-object-page.46657.html) (National Gallery of Art, Open Access). Reproductions are resized and cropped within the product demonstration. |

Skill previews reproduce the corresponding pinned upstream `SKILL.md` instructions.
Their licenses above also apply to the preview files. Sources and revisions are
recorded in `apps/web/skill-catalog/sources.json`; package and preview checksums are
recorded in `packages/shared/src/domain/skill-catalog.json`.

JavaScript packages are pinned in `package-lock.json`. Their copyright and license
files remain with the installed packages. Built Web assets retain the notices
emitted by the bundler. Redistributors must preserve the licenses and notices
of all dependencies included in their artifacts.

The macOS application additionally aggregates Node.js/npm, Git, Git LFS, Git
Credential Manager, Sparkle, Codex, sharp/libvips and their dependencies.
See `apps/desktop/THIRD-PARTY.md` and the pinned native source manifest
`apps/desktop/third-party-sources.json` for notices and corresponding-source handling.
Apache-2.0 does not relicense GPL/LGPL-covered components or restrict their rights.
