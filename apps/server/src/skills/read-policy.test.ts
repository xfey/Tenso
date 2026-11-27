import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listUserSkills, readUserSkill } from "./index.js";
import {
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_PREVIEW_BYTES,
  MAX_SKILL_PREVIEW_ITEMS,
  MAX_SKILL_PREVIEW_METADATA_BYTES,
  MAX_SKILL_PREVIEW_SCAN_ENTRIES,
} from "./constants.js";

function markdown(name: string, description = "Test skill", body = "# Skill") {
  return `---\nname: ${name}\ndescription: ${description}\n---\n${body}`;
}
function fixture(
  run: (f: { root: string; add: (name: string, content?: string | Buffer) => string }) => void,
) {
  const directory = mkdtempSync(join(tmpdir(), "tutti-skill-read-"));
  const root = join(directory, "skills");
  mkdirSync(root);
  try {
    run({
      root,
      add(name, content = markdown(name)) {
        const path = join(root, name, "SKILL.md");
        mkdirSync(join(root, name), { recursive: true });
        writeFileSync(path, content);
        return path;
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("Skills read policies", () => {
  it("rejects manually oversized full reads before allocating the file body", () => {
    fixture(({ root, add }) => {
      const path = add("oversized");
      truncateSync(path, MAX_SKILL_FILE_BYTES + 1);
      expect(() => readUserSkill(root, "oversized")).toThrowError(
        expect.objectContaining({ code: "read_limit_exceeded" }),
      );
      expect(listUserSkills(root)).toEqual([]);
      expect(listUserSkills(root, { mode: "preview" })[0]?.name).toBe("oversized");
    });
  });

  it("bounds previews without applying the preview budget to full runtime reads", () =>
    fixture(({ root, add }) => {
      const header = markdown("guide", "Guide", "");
      const content = header + "x".repeat(MAX_SKILL_PREVIEW_BYTES - Buffer.byteLength(header));
      const path = add("guide", content);
      expect(readUserSkill(root, "guide", { mode: "preview" }).skill_md).toBe(content);
      writeFileSync(path, content + "x");
      expect(() => readUserSkill(root, "guide", { mode: "preview" })).toThrowError(
        expect.objectContaining({ code: "read_limit_exceeded" }),
      );
      expect(readUserSkill(root, "guide").skill_md).toBe(content + "x");
      expect(listUserSkills(root, { mode: "preview" })).toEqual(listUserSkills(root));
    }));

  it("does not silently omit a valid skill whose metadata exceeds the preview budget", () =>
    fixture(({ root, add }) => {
      add("large", markdown("large", "x".repeat(MAX_SKILL_PREVIEW_METADATA_BYTES)));
      expect(() => listUserSkills(root, { mode: "preview" })).toThrowError(
        expect.objectContaining({ code: "read_limit_exceeded" }),
      );
      expect(listUserSkills(root)).toHaveLength(1);
    }));

  it("returns no partial list on item budget exhaustion", () =>
    fixture(({ root, add }) => {
      for (let i = 0; i <= MAX_SKILL_PREVIEW_ITEMS; i++) add(`skill_${i}`);
      expect(() => listUserSkills(root, { mode: "preview" })).toThrowError(
        expect.objectContaining({ code: "read_limit_exceeded" }),
      );
      expect(listUserSkills(root)).toHaveLength(MAX_SKILL_PREVIEW_ITEMS + 1);
    }));

  it("bounds directory enumeration before collecting entries", () =>
    fixture(({ root }) => {
      for (let i = 0; i <= MAX_SKILL_PREVIEW_SCAN_ENTRIES; i++)
        writeFileSync(join(root, `note_${i}`), "");
      expect(() => listUserSkills(root, { mode: "preview" })).toThrowError(
        expect.objectContaining({ code: "read_limit_exceeded" }),
      );
    }));

  it("bounds the serialized metadata response as well as the item count", () =>
    fixture(({ root, add }) => {
      for (let i = 0; i < 32; i++) add(`skill_${i}`, markdown(`skill_${i}`, "x".repeat(18000)));
      expect(() => listUserSkills(root, { mode: "preview" })).toThrowError(
        expect.objectContaining({ code: "read_limit_exceeded" }),
      );
    }));

  it.each(["full", "preview"] as const)(
    "rejects symlink escapes and non-file content in %s mode",
    (mode) =>
      fixture(({ root, add }) => {
        const target = add("target");
        mkdirSync(join(root, "file_link"));
        symlinkSync(target, join(root, "file_link", "SKILL.md"));
        symlinkSync(join(root, "target"), join(root, "dir_link"));
        mkdirSync(join(root, "not_file", "SKILL.md"), { recursive: true });
        for (const name of ["file_link", "dir_link", "not_file"]) {
          expect(() => readUserSkill(root, name, { mode })).toThrowError(
            expect.objectContaining({ code: "validation_failed" }),
          );
        }
        const rootLink = join(root, "root_link");
        symlinkSync(root, rootLink);
        expect(() => listUserSkills(rootLink, { mode })).toThrowError(
          expect.objectContaining({ code: "validation_failed" }),
        );
        expect(listUserSkills(root, { mode }).map((skill) => skill.name)).toEqual(["target"]);
      }),
  );

  it("rejects invalid names, malformed UTF-8 and mismatched metadata without leaking paths", () =>
    fixture(({ root, add }) => {
      for (const name of ["../target", "a/b", "a\\b", "x".repeat(97), ""]) {
        expect(() => readUserSkill(root, name)).toThrowError(
          expect.objectContaining({ code: "invalid_skill_name" }),
        );
      }
      add("binary", Buffer.from([0xff, 0xfe]));
      add("mismatch", markdown("other"));
      for (const name of ["binary", "mismatch"])
        expect(() => readUserSkill(root, name)).toThrowError(
          expect.objectContaining({ code: "validation_failed" }),
        );
      expect(() => readUserSkill(root, "missing")).toThrow("Skill does not exist");
      expect(listUserSkills(join(root, "missing"))).toEqual([]);
    }));

  it("preserves CRLF metadata and ignores a split multibyte body tail in metadata-only reads", () =>
    fixture(({ root, add }) => {
      add("unicode", markdown("unicode", "中文说明", "界".repeat(100000)).replace(/\n/g, "\r\n"));
      expect(listUserSkills(root, { mode: "preview" })[0]?.description).toBe("中文说明");
    }));
});
