import { SkillServiceError } from "./errors.js";

const SKILL_NAME_PATTERN = /^[a-z0-9_-]+$/u;

export type ParsedSkillMarkdown = {
  name: string;
  description: string;
  short_description?: string;
};

export function isValidSkillName(value: string): boolean {
  return value.length <= 96 && SKILL_NAME_PATTERN.test(value);
}

/** Keep import preflight and runtime reads consistent; partial applies only to bounded prefixes. */
export function decodeSkillMarkdown(bytes: Uint8Array, partial = false): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: partial });
  } catch {
    throw new SkillServiceError("validation_failed", "Skill text is not valid UTF-8");
  }
}

export function parseSkillMarkdown(skillMd: string): ParsedSkillMarkdown {
  const frontmatter = extractFrontmatter(skillMd);
  const values = parseSimpleYamlFrontmatter(frontmatter);
  const name = values.get("name");
  const description = values.get("description");
  const shortDescription =
    values.get("metadata.short-description") ??
    values.get("metadata.short_description") ??
    values.get("short_description");

  if (name === undefined || description === undefined) {
    throw new SkillServiceError("validation_failed", "SKILL.md metadata is incomplete");
  }
  if (!isValidSkillName(name)) {
    throw new SkillServiceError("validation_failed", "Skill name is invalid");
  }

  return {
    name,
    description,
    ...(shortDescription === undefined ? {} : { short_description: shortDescription }),
  };
}

function extractFrontmatter(skillMd: string): string {
  const normalized = skillMd.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new SkillServiceError("validation_failed", "SKILL.md frontmatter is missing");
  }
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) {
    throw new SkillServiceError("validation_failed", "SKILL.md frontmatter is missing");
  }

  return normalized.slice(4, end);
}

function parseSimpleYamlFrontmatter(frontmatter: string): Map<string, string> {
  const values = new Map<string, string>();
  let section: string | undefined;
  for (const rawLine of frontmatter.split("\n")) {
    const line = rawLine.trimEnd();
    if (line.trim() === "" || line.trimStart().startsWith("#")) {
      continue;
    }

    const nested = /^(\s+)([A-Za-z0-9_.-]+):\s*(.*)$/u.exec(line);
    if (nested !== null && section !== undefined) {
      const key = nested[2];
      const rawValue = nested[3];
      if (key !== undefined && rawValue !== undefined && rawValue.trim() !== "") {
        values.set(`${section}.${key}`, parseFrontmatterScalar(rawValue));
      }
      continue;
    }

    const topLevel = /^([A-Za-z0-9_.-]+):\s*(.*)$/u.exec(line);
    if (topLevel === null) {
      throw new SkillServiceError("validation_failed", "SKILL.md frontmatter is invalid");
    }

    const key = topLevel[1];
    const rawValue = topLevel[2];
    if (key === undefined || rawValue === undefined) {
      throw new SkillServiceError("validation_failed", "SKILL.md frontmatter is invalid");
    }
    if (rawValue.trim() === "") {
      section = key;
      continue;
    }
    section = undefined;
    values.set(key, parseFrontmatterScalar(rawValue));
  }

  return values;
}

function parseFrontmatterScalar(rawValue: string): string {
  const value = rawValue.trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}
