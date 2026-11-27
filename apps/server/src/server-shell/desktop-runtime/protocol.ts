export type DesktopRequest =
  | { id: number; action: "boot" | "open" | "status" | "quit" }
  | { id: number; action: "protocol"; url: string };

export function parseDesktopRequest(line: string): DesktopRequest {
  if (Buffer.byteLength(line) > 8192) throw new Error("invalid_request");
  const value: unknown = JSON.parse(line);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("invalid_request");
  const v = value as Record<string, unknown>;
  if (!Number.isSafeInteger(v.id) || (v.id as number) < 1) throw new Error("invalid_request");
  if (
    v.action === "protocol" &&
    typeof v.url === "string" &&
    v.url.length < 4096 &&
    Object.keys(v).sort().join() === "action,id,url"
  ) {
    return v as DesktopRequest;
  }
  if (
    ["boot", "open", "status", "quit"].includes(v.action as string) &&
    Object.keys(v).sort().join() === "action,id"
  ) {
    return v as DesktopRequest;
  }
  throw new Error("invalid_request");
}
