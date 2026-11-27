export type ClassValue = string | false | null | undefined;

export function cn(...values: ClassValue[]): string {
  return values
    .filter((value): value is string => typeof value === "string" && value !== "")
    .join(" ");
}
