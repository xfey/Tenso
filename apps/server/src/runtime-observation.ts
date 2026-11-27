/** Notifications and diagnostics cannot change committed work or prevent cleanup.
 * A failed canonical write must still be retried/recovered by its owner; this
 * helper cannot make it successful. Never use it to bypass permission checks or resource shutdown.
 */
export function observeRuntime(callback: () => void, onError?: (error: unknown) => void): void {
  try {
    callback();
  } catch (error) {
    try {
      onError?.(error);
    } catch {
      // A failing diagnostic sink must not replace the observed failure.
    }
  }
}
