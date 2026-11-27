import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fitsModelInput, splitModelSource } from "../input-budget.js";
import { renderPromptTemplate } from "../../../prompt-templates/index.js";

/** Invocation-owned files are deleted by the existing process lifecycle owner. */
export function prepareModelSourceInput(
  prompt: string,
  tempRoot: string,
): {
  prompt: string;
  chunked: boolean;
} {
  if (fitsModelInput(prompt)) return { prompt, chunked: false };
  const directory = join(tempRoot, "source-input");
  mkdirSync(directory, { mode: 0o700 });
  const parts = splitModelSource(prompt);
  parts.forEach((part, index) =>
    writeFileSync(join(directory, `${index + 1}.txt`), part, { mode: 0o600 }),
  );
  return {
    chunked: true,
    prompt: renderPromptTemplate({
      templateKey: "codex.source_input",
      variables: { source_directory: directory, part_count: parts.length },
    }),
  };
}
