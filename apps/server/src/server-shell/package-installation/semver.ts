const NUMERIC_IDENTIFIER = "(?:0|[1-9]\\d*)";
const NON_NUMERIC_IDENTIFIER = "(?:\\d*[A-Za-z-][0-9A-Za-z-]*)";
const PRERELEASE_IDENTIFIER = `(?:${NUMERIC_IDENTIFIER}|${NON_NUMERIC_IDENTIFIER})`;
const EXACT_SEMVER_PATTERN = new RegExp(
  `^(${NUMERIC_IDENTIFIER})\\.(${NUMERIC_IDENTIFIER})\\.(${NUMERIC_IDENTIFIER})` +
    `(?:-(${PRERELEASE_IDENTIFIER}(?:\\.${PRERELEASE_IDENTIFIER})*))?` +
    "(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$",
  "u",
);

declare const exactSemverBrand: unique symbol;

export type ExactSemver = string & { readonly [exactSemverBrand]: true };

type ParsedSemver = {
  raw: ExactSemver;
  core: readonly [string, string, string];
  prerelease: readonly string[];
};

function parse(value: string): ParsedSemver | null {
  const match = EXACT_SEMVER_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const major = match[1];
  const minor = match[2];
  const patch = match[3];
  if (major === undefined || minor === undefined || patch === undefined) {
    return null;
  }
  return {
    raw: value as ExactSemver,
    core: [major, minor, patch],
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

export function parseExactSemver(value: unknown): ExactSemver | null {
  if (typeof value !== "string" || value.trim() !== value) {
    return null;
  }
  return parse(value)?.raw ?? null;
}

function compareNumeric(left: string, right: string): number {
  if (left.length !== right.length) {
    return left.length < right.length ? -1 : 1;
  }
  return left === right ? 0 : left < right ? -1 : 1;
}

export function compareExactSemver(left: ExactSemver, right: ExactSemver): number {
  const parsedLeft = parse(left);
  const parsedRight = parse(right);
  if (parsedLeft === null || parsedRight === null) {
    throw new Error("Cannot compare invalid SemVer values.");
  }

  for (let index = 0; index < parsedLeft.core.length; index += 1) {
    const comparison = compareNumeric(parsedLeft.core[index] ?? "", parsedRight.core[index] ?? "");
    if (comparison !== 0) {
      return comparison;
    }
  }

  if (parsedLeft.prerelease.length === 0 || parsedRight.prerelease.length === 0) {
    if (parsedLeft.prerelease.length === parsedRight.prerelease.length) {
      return 0;
    }
    return parsedLeft.prerelease.length === 0 ? 1 : -1;
  }

  const length = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = parsedLeft.prerelease[index];
    const rightIdentifier = parsedRight.prerelease[index];
    if (leftIdentifier === undefined || rightIdentifier === undefined) {
      return leftIdentifier === undefined ? -1 : 1;
    }
    if (leftIdentifier === rightIdentifier) {
      continue;
    }
    const leftNumeric = /^\d+$/u.test(leftIdentifier);
    const rightNumeric = /^\d+$/u.test(rightIdentifier);
    if (leftNumeric && rightNumeric) {
      return compareNumeric(leftIdentifier, rightIdentifier);
    }
    if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    }
    return leftIdentifier < rightIdentifier ? -1 : 1;
  }
  return 0;
}

export function semverMajor(version: ExactSemver): number | null {
  const major = parse(version)?.core[0];
  if (major === undefined || major.length > 6) {
    return null;
  }
  const parsed = Number.parseInt(major, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
