import type {
  ReferenceAuthorization,
  ReferenceAuthorizationRequired,
} from "@tutti/shared/schemas/api";
import { ExternalReferenceTransportError } from "@tutti/relay-client";
import { ReferenceCacheError } from "./cache.js";
import type { ReferenceInvocation } from "./service.js";

export const REFERENCE_AUTHORIZATION_WAIT_MS = 5 * 60_000;

export class ReferenceAuthorizationRequiredError extends Error {
  readonly code = "reference_authorization_required";
  readonly continuation = "explicit_request";
  constructor(
    readonly result: ReferenceAuthorizationRequired,
    readonly waitTimedOut = false,
  ) {
    super("reference_authorization_required");
  }
}

type StatusReader = (
  ref: string,
  invocation: ReferenceInvocation,
) => Promise<ReferenceAuthorization>;

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(new ReferenceCacheError("reference_request_cancelled"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** One bounded wait budget per invocation; no model replay or durable task restart. */
export class ReferenceAuthorizationWait {
  private deadline: number | undefined;
  private readonly pending = new Map<string, Promise<void>>();

  constructor(private readonly status?: StatusReader) {}

  async run<T>(invocation: ReferenceInvocation, operation: () => Promise<T>): Promise<T> {
    const resumed = new Set<string>();
    for (;;) {
      invocation.signal?.throwIfAborted();
      if (Date.parse(invocation.expires_at) <= Date.now())
        throw new ReferenceCacheError("reference_invocation_expired");
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof ReferenceAuthorizationRequiredError) || !this.status) throw error;
        const ref = error.result.authorization.authorization_ref;
        // Authorization is not evidence of document permission. Never loop on a stale grant.
        if (resumed.has(ref)) throw error;
        let waiting = this.pending.get(ref);
        if (!waiting) {
          this.deadline ??= Date.now() + REFERENCE_AUTHORIZATION_WAIT_MS;
          waiting = this.wait(invocation, error).finally(() => this.pending.delete(ref));
          this.pending.set(ref, waiting);
        }
        await waiting;
        resumed.add(ref);
      }
    }
  }

  private async wait(
    invocation: ReferenceInvocation,
    challenge: ReferenceAuthorizationRequiredError,
  ) {
    let authorization = challenge.result.authorization;
    const deadline = Math.min(
      this.deadline!,
      Date.parse(invocation.expires_at),
      Date.parse(authorization.expires_at),
    );
    const timeout = () =>
      new ReferenceAuthorizationRequiredError(
        { kind: "authorization_required", authorization },
        true,
      );
    if (deadline <= Date.now() || authorization.status === "expired") throw timeout();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadline - Date.now());
    const signal = AbortSignal.any([
      controller.signal,
      ...(invocation.signal ? [invocation.signal] : []),
    ]);
    try {
      let attempt = 0;
      for (;;) {
        signal.throwIfAborted();
        try {
          const next = await this.status!(authorization.authorization_ref, {
            ...invocation,
            signal,
          });
          signal.throwIfAborted();
          if (
            next.authorization_ref !== authorization.authorization_ref ||
            next.profile !== authorization.profile
          )
            throw new ExternalReferenceTransportError("reference_transport_invalid_response");
          authorization = next;
          if (authorization.status === "authorized") return;
          if (authorization.status === "expired") throw timeout();
        } catch (error) {
          // Only transient transport failures can continue the same bounded wait.
          if (
            !(error instanceof ExternalReferenceTransportError) ||
            ![
              "reference_transport_unavailable",
              "reference_control_unavailable",
              "feishu_rate_limited",
            ].includes(error.reasonCode)
          )
            throw error;
        }
        await delay([2_000, 5_000, 10_000][attempt++] ?? 15_000, signal);
      }
    } catch (error) {
      if (invocation.signal?.aborted) throw new ReferenceCacheError("reference_request_cancelled");
      if (Date.parse(invocation.expires_at) <= Date.now())
        throw new ReferenceCacheError("reference_invocation_expired");
      if (controller.signal.aborted) throw timeout();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
