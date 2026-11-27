import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { createProjectId } from "@tutti/shared/ids";

import {
  SkillServiceError,
  deleteUserSkill,
  getProjectUserSkillsRoot,
  importUserSkillZip,
  listUserSkills,
  parseSkillMarkdown,
  readUserSkill,
} from "./index.js";

type ZipEntryFixture = {
  path: string;
  body?: string | Buffer;
  mode?: number;
};

const REGULAR_FILE_MODE = 0o100644;

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "tutti-skills-"));
}

function tempProjectSkillsRoot(tuttiHome: string): string {
  return getProjectUserSkillsRoot(tuttiHome, createProjectId());
}

function skillMd(name: string, description = "Test skill"): string {
  return `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  short-description: Short ${name}\n---\n\n# ${name}\n`;
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let index = 0; index < 8; index += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(entries: ZipEntryFixture[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.path, "utf8");
    const body = Buffer.isBuffer(entry.body) ? entry.body : Buffer.from(entry.body ?? "", "utf8");
    const crc = crc32(body);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(body.byteLength, 18);
    localHeader.writeUInt32LE(body.byteLength, 22);
    localHeader.writeUInt16LE(name.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(body.byteLength, 20);
    centralHeader.writeUInt32LE(body.byteLength, 24);
    centralHeader.writeUInt16LE(name.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(((entry.mode ?? REGULAR_FILE_MODE) << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, name);
    offset += localHeader.byteLength + name.byteLength + body.byteLength;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

async function withHome<T>(fn: (home: string) => Promise<T> | T): Promise<T> {
  const home = tempHome();
  try {
    return await fn(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function expectImportRejected(
  entry: ZipEntryFixture[] | Buffer,
  expectedCode: SkillServiceError["code"],
): Promise<void> {
  await withHome(async (home) => {
    const userSkillsRoot = tempProjectSkillsRoot(home);
    await expect(
      importUserSkillZip({
        userSkillsRoot,
        fileName: "skill.zip",
        zipBuffer: Buffer.isBuffer(entry) ? entry : zip(entry),
      }),
    ).rejects.toMatchObject({ code: expectedCode });
  });
}

describe("user skills service", () => {
  it("parses SKILL.md frontmatter", () => {
    expect(parseSkillMarkdown(skillMd("read-main-chat"))).toEqual({
      name: "read-main-chat",
      description: "Test skill",
      short_description: "Short read-main-chat",
    });
    expect(() => parseSkillMarkdown("# Missing\n")).toThrow(SkillServiceError);
  });

  it("imports, replaces, lists, reads, and deletes a root-direct skill", async () => {
    await withHome(async (home) => {
      const userSkillsRoot = tempProjectSkillsRoot(home);
      const first = await importUserSkillZip({
        userSkillsRoot,
        fileName: "read-main-chat.zip",
        zipBuffer: zip([
          { path: "SKILL.md", body: skillMd("read-main-chat") },
          { path: "assets/notes.md", body: "supporting notes" },
        ]),
      });

      expect(first.disposition).toEqual({ kind: "created", skill_name: "read-main-chat" });
      expect(first.skill).toMatchObject({
        name: "read-main-chat",
        description: "Test skill",
        source: "user",
        enabled: true,
      });
      expect(first.skill.skill_md).toContain("# read-main-chat");
      expect(listUserSkills(userSkillsRoot).map((skill) => skill.name)).toEqual(["read-main-chat"]);
      expect(readUserSkill(userSkillsRoot, "read-main-chat").skill_md).toContain("read-main-chat");
      expect(readUserSkill(userSkillsRoot, "read-main-chat")).not.toHaveProperty("path");

      const replaced = await importUserSkillZip({
        userSkillsRoot,
        fileName: "read-main-chat.zip",
        zipBuffer: zip([{ path: "SKILL.md", body: skillMd("read-main-chat", "Updated skill") }]),
      });
      expect(replaced.disposition).toEqual({ kind: "replaced", skill_name: "read-main-chat" });
      expect(readUserSkill(userSkillsRoot, "read-main-chat").description).toBe("Updated skill");
      expect(readFileSync(join(userSkillsRoot, "read-main-chat", "SKILL.md"), "utf8")).toContain(
        "Updated skill",
      );

      expect(deleteUserSkill(userSkillsRoot, "read-main-chat")).toEqual({
        kind: "deleted",
        skill_name: "read-main-chat",
      });
      expect(deleteUserSkill(userSkillsRoot, "read-main-chat")).toEqual({
        kind: "not_found",
        skill_name: "read-main-chat",
      });
      expect(listUserSkills(userSkillsRoot)).toEqual([]);
    });
  });

  it("keeps skills isolated by project root under the same TUTTI_HOME", async () => {
    await withHome(async (home) => {
      const firstProjectSkillsRoot = getProjectUserSkillsRoot(home, createProjectId());
      const secondProjectSkillsRoot = getProjectUserSkillsRoot(home, createProjectId());

      await importUserSkillZip({
        userSkillsRoot: firstProjectSkillsRoot,
        fileName: "review-helper.zip",
        zipBuffer: zip([{ path: "SKILL.md", body: skillMd("review-helper") }]),
      });

      expect(listUserSkills(firstProjectSkillsRoot).map((skill) => skill.name)).toEqual([
        "review-helper",
      ]);
      expect(listUserSkills(secondProjectSkillsRoot)).toEqual([]);
      expect(() => readUserSkill(secondProjectSkillsRoot, "review-helper")).toThrow(
        SkillServiceError,
      );
    });
  });

  it("rejects malformed UTF-8 before installing or replacing a skill", async () => {
    await withHome(async (home) => {
      const userSkillsRoot = tempProjectSkillsRoot(home);
      const original = skillMd("guide");
      await importUserSkillZip({
        userSkillsRoot,
        fileName: "guide.zip",
        zipBuffer: zip([{ path: "SKILL.md", body: original }]),
      });
      for (const name of ["guide", "new_skill"]) {
        await expect(
          importUserSkillZip({
            userSkillsRoot,
            fileName: "skill.zip",
            zipBuffer: zip([
              {
                path: "SKILL.md",
                body: Buffer.concat([Buffer.from(skillMd(name)), Buffer.from([0xff])]),
              },
            ]),
          }),
        ).rejects.toMatchObject({ code: "validation_failed" });
      }
      expect(readUserSkill(userSkillsRoot, "guide").skill_md).toBe(original);
      expect(existsSync(join(userSkillsRoot, "new_skill"))).toBe(false);
    });
  });

  it("imports a single-root skill and stores only the skill contents", async () => {
    await withHome(async (home) => {
      const userSkillsRoot = tempProjectSkillsRoot(home);
      await importUserSkillZip({
        userSkillsRoot,
        fileName: "read-worklist.zip",
        zipBuffer: zip([
          { path: "read-worklist/SKILL.md", body: skillMd("read-worklist") },
          { path: "read-worklist/references/guide.md", body: "guide" },
        ]),
      });

      expect(existsSync(join(userSkillsRoot, "read-worklist", "SKILL.md"))).toBe(true);
      expect(existsSync(join(userSkillsRoot, "read-worklist", "references", "guide.md"))).toBe(
        true,
      );
      expect(existsSync(join(userSkillsRoot, "read-worklist", "read-worklist"))).toBe(false);
      expect(statSync(join(userSkillsRoot, "read-worklist", "SKILL.md")).mode & 0o777).toBe(0o600);
    });
  });

  it("imports skill scripts, dependency manifests, nested archives, and executable files", async () => {
    await withHome(async (home) => {
      const userSkillsRoot = tempProjectSkillsRoot(home);
      await importUserSkillZip({
        userSkillsRoot,
        fileName: "review-helper.zip",
        zipBuffer: zip([
          { path: "review-helper/SKILL.md", body: skillMd("review-helper") },
          {
            path: "review-helper/scripts/run.sh",
            body: "#!/usr/bin/env bash\necho review\n",
            mode: 0o100755,
          },
          { path: "review-helper/package.json", body: '{"type":"module"}' },
          { path: "review-helper/requirements.txt", body: "requests\n" },
          { path: "review-helper/assets/reference.zip", body: "PK\u0003\u0004" },
        ]),
      });

      expect(
        readFileSync(join(userSkillsRoot, "review-helper", "scripts", "run.sh"), "utf8"),
      ).toContain("echo review");
      expect(readFileSync(join(userSkillsRoot, "review-helper", "package.json"), "utf8")).toContain(
        '"type":"module"',
      );
      expect(
        readFileSync(join(userSkillsRoot, "review-helper", "requirements.txt"), "utf8"),
      ).toContain("requests");
      expect(
        readFileSync(join(userSkillsRoot, "review-helper", "assets", "reference.zip")),
      ).toEqual(Buffer.from("PK\u0003\u0004"));
      expect(
        statSync(join(userSkillsRoot, "review-helper", "scripts", "run.sh")).mode & 0o777,
      ).toBe(0o700);
      expect(statSync(join(userSkillsRoot, "review-helper", "package.json")).mode & 0o777).toBe(
        0o600,
      );
    });
  });

  it("rejects invalid zip content and invalid skill metadata", async () => {
    await expectImportRejected(Buffer.from("not a zip"), "invalid_zip");
    await expectImportRejected([], "invalid_zip");
    await expectImportRejected(
      [{ path: "read-main-chat/notes.md", body: "missing" }],
      "validation_failed",
    );
    await expectImportRejected(
      [{ path: "SKILL.md", body: "---\nname: Bad\n---\n" }],
      "validation_failed",
    );
    await expectImportRejected(
      [{ path: "wrong-root/SKILL.md", body: skillMd("read-main-chat") }],
      "validation_failed",
    );
  });

  it("rejects unsafe zip entries", async () => {
    await expectImportRejected(
      [{ path: "read-main-chat/../SKILL.md", body: skillMd("read-main-chat") }],
      "validation_failed",
    );
    await expectImportRejected(
      [{ path: "/read-main-chat/SKILL.md", body: skillMd("read-main-chat") }],
      "validation_failed",
    );
    await expectImportRejected(
      [
        { path: "read-main-chat/SKILL.md", body: skillMd("read-main-chat") },
        { path: "read-main-chat/link", body: "target", mode: 0o120777 },
      ],
      "validation_failed",
    );
    await expectImportRejected(
      [
        { path: "read-main-chat/SKILL.md", body: skillMd("read-main-chat") },
        { path: "read-main-chat/fifo", body: "", mode: 0o010644 },
      ],
      "validation_failed",
    );
    await expectImportRejected(
      [
        { path: "a/SKILL.md", body: skillMd("a") },
        { path: "b/SKILL.md", body: skillMd("b") },
      ],
      "validation_failed",
    );
  });
});
