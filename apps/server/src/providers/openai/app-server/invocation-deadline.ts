import type { CodexAppServerInvocation } from "./invocation-lifecycle.js";

// Managed access has an overall deadline in addition to per-RPC and per-turn
// timeouts. Close the actual process tree; do not abandon a Promise that can keep
// writing after its model credential lease has been returned.
export function armInvocationDeadline(
  invocation: CodexAppServerInvocation,
  deadline: number | undefined,
): () => void {
  if (deadline === undefined) return () => {};
  const timer = setTimeout(
    () => {
      void invocation.close().catch(() => {
        // The adapter's finally awaits the same close and records lifecycle failure.
      });
    },
    Math.max(1, deadline - Date.now()),
  );
  timer.unref();
  return () => clearTimeout(timer);
}
