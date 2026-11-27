import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { curatedSkillCatalog } from "@tutti/shared/domain";
import {
  importUserSkillZip,
  listUserSkills,
  deleteUserSkill,
} from "../../server/src/skills/index.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const catalog = curatedSkillCatalog;
const home = mkdtempSync(join(tmpdir(), "tenso-market-verify-"));
try {
  for (const entry of catalog) {
    const bytes = readFileSync(join(root, "packages", entry.name + ".zip"));
    const preview = readFileSync(join(root, "previews", entry.name + ".md"));
    assert.equal(bytes.length, entry.size);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256);
    assert.equal(preview.length, entry.previewSize);
    assert.equal(createHash("sha256").update(preview).digest("hex"), entry.previewSha256);
    const imported = await importUserSkillZip({
      userSkillsRoot: home,
      zipBuffer: bytes,
      fileName: entry.name + ".zip",
    });
    assert.equal(imported.disposition.kind, "created");
    assert.equal(imported.skill.name, entry.name);
    assert.equal(imported.skill.revision, entry.releases.at(-1)?.contentSha256);
    assert.equal(imported.skill.skill_md, preview.toString("utf8"));
    const provenance = JSON.parse(
      readFileSync(join(home, entry.name, "TENSO-SOURCE.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(provenance.revision, entry.revision);
    assert.equal(provenance.package_version, entry.version);
    assert.equal(provenance.license, entry.license);
    assert.ok(["LICENSE", "LICENSE.txt"].some((name) => existsSync(join(home, entry.name, name))));
    console.log("Verified install, preview and attribution:", entry.name);
  }
  assert.equal(listUserSkills(home).length, catalog.length);
  for (const entry of catalog) assert.equal(deleteUserSkill(home, entry.name).kind, "deleted");
  assert.equal(listUserSkills(home).length, 0);
} finally {
  rmSync(home, { recursive: true, force: true });
}
