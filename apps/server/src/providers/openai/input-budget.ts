// UTF-8 bytes are a conservative upper bound for byte-based model tokenizers.
// This is an admission budget, not a claim to know a custom gateway's tokenizer.
export const MAX_MODEL_INPUT_TOKENS = 64_000;
export const MODEL_INPUT_RESERVE_TOKENS = 8_000;

export function modelInputBudget(knownContextTokens?: number): number {
  return Math.min(
    MAX_MODEL_INPUT_TOKENS,
    knownContextTokens === undefined
      ? MAX_MODEL_INPUT_TOKENS
      : Math.floor(knownContextTokens * 0.7),
  );
}

export function fitsModelInput(text: string, knownContextTokens?: number): boolean {
  return (
    Buffer.byteLength(text, "utf8") <=
    modelInputBudget(knownContextTokens) - MODEL_INPUT_RESERVE_TOKENS
  );
}

/** Lossless Unicode chunks; joining them reproduces the original source exactly. */
export function splitModelSource(text: string, maxBytes = 16_000): string[] {
  const chunks: string[] = [];
  let part = "";
  let bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes && part !== "") {
      chunks.push(part);
      part = "";
      bytes = 0;
    }
    part += character;
    bytes += size;
  }
  if (part !== "") chunks.push(part);
  return chunks;
}
