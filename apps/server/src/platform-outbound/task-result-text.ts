import { Value } from "@sinclair/typebox/value";
import { TaskResultRefSchema } from "@tutti/shared/schemas/api";

function excerpt(value: string, limit: number): string {
  const characters = [...value.trim()];
  return characters.length <= limit
    ? characters.join("")
    : `${characters.slice(0, limit - 1).join("")}…`;
}

/** Presentation only: never parses fallback prose or rewrites canonical results. */
export function platformTaskResultText(value: unknown): string | undefined {
  if (!Value.Check(TaskResultRefSchema, value)) return undefined;

  const title = value.status === "completed" ? "Task completed" : "Task failed";
  const summary =
    (value.status === "completed" ? value.final_note?.trim() : undefined) || value.summary.trim();
  const parts = [title, excerpt(value.task_title, 240)];
  if (summary !== "") parts.push(excerpt(summary, 1_600));

  // Keep discoverability of deliverables without repeating the full file inventory.
  const files = value.generated_files ?? [];
  if (files.length > 0) {
    const names = files.slice(0, 3).map((file) => excerpt(file.name.replace(/\s+/gu, " "), 120));
    parts.push(`Files: ${names.join(", ")}${files.length > 3 ? ` (+${files.length - 3})` : ""}`);
  }
  return parts.join("\n\n");
}
