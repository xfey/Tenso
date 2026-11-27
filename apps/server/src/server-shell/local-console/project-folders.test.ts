import {
  realpathSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createIdempotencyKey } from "@tutti/shared/ids";
import { createProjectFolder, projectFolderName } from "./project-folders.js";

const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tenso-folder-test-")));
  roots.push(root);
  const options = { tuttiHome: join(root, ".tutti"), defaultDirectory: join(root, "Tenso") };
  return {
    root,
    options,
    input: { request_ref: createIdempotencyKey(), display_name: "我的项目" },
  };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("creates the default location lazily, avoids existing files and folders, and replays after reopening the receipt store", () => {
  const f = fixture();
  expect(existsSync(f.options.defaultDirectory)).toBe(false);
  const first = createProjectFolder({ ...f.options, input: f.input });
  expect(first.workspace_path).toBe(join(f.options.defaultDirectory, "我的项目"));
  expect(readdirSync(first.workspace_path)).toEqual([]);
  writeFileSync(join(first.workspace_path, "keep.txt"), "existing content");
  expect(createProjectFolder({ ...f.options, input: f.input })).toEqual(first);
  writeFileSync(join(f.options.defaultDirectory, "我的项目-2"), "keep file");
  const second = createProjectFolder({
    ...f.options,
    input: { ...f.input, request_ref: createIdempotencyKey() },
  });
  expect(second.workspace_path).toBe(join(f.options.defaultDirectory, "我的项目-3"));
  expect(readFileSync(join(first.workspace_path, "keep.txt"), "utf8")).toBe("existing content");
  expect(readFileSync(join(f.options.defaultDirectory, "我的项目-2"), "utf8")).toBe("keep file");
  expect(() =>
    createProjectFolder({ ...f.options, input: { ...f.input, display_name: "Changed" } }),
  ).toThrow(/changed/i);
});

it("uses a selected parent, preserves an existing symlink, and rejects replaced allocations", () => {
  const f = fixture();
  const parent = join(f.root, "custom");
  mkdirSync(parent);
  symlinkSync(parent, join(parent, "我的项目"));
  const input = { ...f.input, parent_directory: parent };
  const result = createProjectFolder({ ...f.options, input });
  expect(result.workspace_path).toBe(join(parent, "我的项目-2"));
  expect(existsSync(f.options.defaultDirectory)).toBe(false);
  renameSync(result.workspace_path, result.workspace_path + "-moved");
  mkdirSync(result.workspace_path);
  expect(() => createProjectFolder({ ...f.options, input })).toThrow(/moved or replaced/);
});

it("never creates a missing custom parent or writes into private application data", () => {
  const f = fixture();
  const missing = join(f.root, "missing");
  expect(() =>
    createProjectFolder({ ...f.options, input: { ...f.input, parent_directory: missing } }),
  ).toThrow(/permissions/);
  expect(existsSync(missing)).toBe(false);
  expect(() =>
    createProjectFolder({
      ...f.options,
      input: { ...f.input, parent_directory: f.options.tuttiHome },
    }),
  ).toThrow(/private application data/);
  expect(() =>
    createProjectFolder({ ...f.options, input: { ...f.input, parent_directory: "relative" } }),
  ).toThrow(/full folder path/);
});

it("keeps Unicode names readable and confines unusual names to one bounded path component", () => {
  expect(projectFolderName("我的项目")).toBe("我的项目");
  expect(projectFolderName("../hello/world\\test")).toBe("-hello-world-test");
  expect(projectFolderName(".. ")).toBe("project");
  expect(projectFolderName("CON")).toBe("project-CON");
  expect(Buffer.byteLength(projectFolderName("🌱".repeat(80)))).toBeLessThanOrEqual(200);
});
