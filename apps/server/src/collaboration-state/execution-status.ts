import type { ExecutionStatusProjection } from "@tutti/shared/schemas/api";

export function createIdleExecutionStatusProjection(
  now: () => Date = () => new Date(),
): ExecutionStatusProjection {
  return {
    status: "idle",
    summary: "Idle",
    updated_at: now().toISOString(),
  };
}
