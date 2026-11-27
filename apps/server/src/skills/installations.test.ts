import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { curatedSkillCatalog } from "@tutti/shared/domain";
import { afterEach, expect, it } from "vitest";
import {
  commitUserSkillImport,
  deleteUserSkill,
  prepareUserSkillZipImport,
  readUserSkill,
} from "./index.js";
import { INSTALL_RECORD, skillContentHash } from "./installations.js";

const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tenso-skill-record-"));
  roots.push(root);
  const entry = curatedSkillCatalog[0]!;
  const bytes = readFileSync(
    new URL(`../../../web/skill-catalog/packages/${entry.name}.zip`, import.meta.url),
  );
  const plan = await prepareUserSkillZipImport({ zipBuffer: bytes, fileName: `${entry.name}.zip` });
  const options = { userSkillsRoot: root, plan, packageHash: entry.sha256, catalogId: entry.name };
  const imported = commitUserSkillImport({ ...options, expectedRevision: null });
  return { root, entry, options, imported };
}

it("records verified catalog provenance and compares full supporting files", async () => {
  const { root, entry, imported } = await fixture();
  expect(imported.skill.installation).toMatchObject({
    source: "catalog",
    version: entry.version,
    package_sha256: entry.sha256,
  });
  expect(imported.skill.locally_modified).toBe(false);
  writeFileSync(join(root, entry.name, "local-notes.txt"), "changed supporting file");
  const current = readUserSkill(root, entry.name);
  expect(current.revision).not.toBe(imported.skill.revision);
  expect(current.locally_modified).toBe(true);
});

it("rejects duplicate installation and stale update/delete without changing existing files", async () => {
  const { root, entry, imported, options } = await fixture();
  expect(() => commitUserSkillImport({ ...options, expectedRevision: null })).toThrow(
    "Skill already exists",
  );
  writeFileSync(join(root, entry.name, "keep.txt"), "keep me");
  expect(() =>
    commitUserSkillImport({ ...options, expectedRevision: imported.skill.revision! }),
  ).toThrow("Skill changed");
  expect(() => deleteUserSkill(root, entry.name, imported.skill.revision)).toThrow("Skill changed");
  const current = readUserSkill(root, entry.name);
  expect(() => commitUserSkillImport({ ...options, expectedRevision: current.revision! })).toThrow(
    "Keep local changes",
  );
  expect(readFileSync(join(root, entry.name, "keep.txt"), "utf8")).toBe("keep me");
});

it("replaces an unchanged install with a verified package and accepts an explicit current deletion", async () => {
  const { root, entry, imported, options } = await fixture();
  expect(
    commitUserSkillImport({ ...options, expectedRevision: imported.skill.revision! }).disposition
      .kind,
  ).toBe("replaced");
  expect(() =>
    commitUserSkillImport({
      ...options,
      packageHash: "0".repeat(64),
      expectedRevision: imported.skill.revision!,
    }),
  ).toThrow("Catalog package");
  expect(readUserSkill(root, entry.name).revision).toBe(imported.skill.revision);
  expect(deleteUserSkill(root, entry.name, imported.skill.revision).kind).toBe("deleted");
});

it("does not follow symlinks or trust a ZIP-provided install record", async () => {
  const { root, entry, imported, options } = await fixture();
  const plan = {
    ...options.plan,
    files: [
      ...options.plan.files,
      {
        path: `${options.plan.rootPrefix}/${INSTALL_RECORD}`,
        data: Buffer.from("{}"),
        mode: 0o600,
      },
    ],
  };
  expect(() =>
    commitUserSkillImport({ ...options, plan, expectedRevision: imported.skill.revision! }),
  ).toThrow("Reserved installation record");
  symlinkSync("/etc/passwd", join(root, entry.name, "unsafe"));
  expect(() => skillContentHash(root, entry.name)).toThrow("unsupported file");
});

it("recognizes unchanged older market installs by full content, never just their name", async () => {
  const { root, entry, imported, options } = await fixture();
  unlinkSync(join(root, entry.name, INSTALL_RECORD));
  expect(readUserSkill(root, entry.name).installation?.source).toBe("catalog");
  expect(
    commitUserSkillImport({ ...options, expectedRevision: imported.skill.revision! }).skill
      .installation?.source,
  ).toBe("catalog");
  unlinkSync(join(root, entry.name, INSTALL_RECORD));
  writeFileSync(join(root, entry.name, "notes.txt"), "local change");
  const custom = readUserSkill(root, entry.name);
  expect(custom.installation).toBeUndefined();
  expect(() => commitUserSkillImport({ ...options, expectedRevision: custom.revision! })).toThrow(
    "Keep local changes",
  );
});
