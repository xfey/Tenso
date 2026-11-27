/** Pure output framing, shared by SDK and app-server. Never invent missing JSON or fields. */
export class StructuredJsonError extends Error {
  constructor(
    public readonly reason: "no_json_object" | "malformed_json",
    public readonly candidateCount: number,
  ) {
    super("Model output is not one complete JSON result.");
  }
}

function scanObjects(text: string) {
  const candidates: string[] = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (start < 0) {
      if (char === "{") {
        start = index;
        depth = 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) {
      candidates.push(text.slice(start, index + 1));
      start = -1;
    }
  }
  return { candidates, incomplete: start >= 0 };
}

export function findJsonObjectCandidates(text: string): string[] {
  return scanObjects(text).candidates;
}

export function parseStructuredJson(value: string): unknown {
  const trimmed = value.trim();
  const text = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed)?.[1]?.trim() ?? trimmed;
  try {
    // Parse the whole envelope first: never turn an array/string into its nested object.
    return JSON.parse(text) as unknown;
  } catch {
    const { candidates, incomplete } = scanObjects(text);
    // Multiple results or an unfinished replacement are ambiguous. Ask the model
    // to correct the format instead of silently accepting an earlier example.
    if (candidates.length === 1 && !incomplete && !/^[["\d-]/u.test(text)) {
      try {
        return JSON.parse(candidates[0]!) as unknown;
      } catch {
        // Preserve the same finite failure below, without the parser's raw excerpt.
      }
    }
    throw new StructuredJsonError(
      candidates.length === 0 ? "no_json_object" : "malformed_json",
      candidates.length,
    );
  }
}
