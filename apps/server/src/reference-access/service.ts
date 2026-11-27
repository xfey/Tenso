import type {
  ExternalReferenceDescriptor,
  ReferenceAuthorization,
} from "@tutti/shared/schemas/api";
import type { ReferenceCopy, ReferenceFetchResult } from "./cache.js";
import { type ExternalReferenceCache, ReferenceCacheError } from "./cache.js";
import { ReferenceAuthorizationWait } from "./authorization-wait.js";
export { ReferenceAuthorizationRequiredError } from "./authorization-wait.js";

export type ReferenceInvocation = {
  reference_invocation_ref: string;
  activity_ref?: string;
  expires_at: string;
  signal?: AbortSignal;
};

type Selection = {
  expires: number;
  sources: Promise<ExternalReferenceDescriptor[]>;
  admitted: Map<string, ExternalReferenceDescriptor>;
  resolutions: Map<string, Promise<ExternalReferenceDescriptor>>;
  authorization: ReferenceAuthorizationWait;
};

export class ExternalReferenceAccess {
  private cache: ExternalReferenceCache | undefined;
  private readonly selections = new Map<string, Selection>();

  constructor(
    private readonly options: {
      createCache: () => ExternalReferenceCache;
      list: (invocation: ReferenceInvocation) => Promise<ExternalReferenceDescriptor[]>;
      read: (sourceRef: string, invocation: ReferenceInvocation) => Promise<ReferenceFetchResult>;
      resolve?: (
        url: string,
        invocation: ReferenceInvocation,
      ) => Promise<ExternalReferenceDescriptor>;
      recordRead: (invocation: ReferenceInvocation, copy: ReferenceCopy) => void;
      authorizationStatus?: (
        ref: string,
        invocation: ReferenceInvocation,
      ) => Promise<ReferenceAuthorization>;
    },
  ) {}

  async list(invocation: ReferenceInvocation): Promise<ExternalReferenceDescriptor[]> {
    const now = Date.now();
    if (
      !Number.isFinite(Date.parse(invocation.expires_at)) ||
      Date.parse(invocation.expires_at) <= now
    )
      throw new ReferenceCacheError("reference_invocation_expired");
    for (const [key, selection] of this.selections)
      if (selection.expires <= now) this.selections.delete(key);
    let selection = this.selections.get(invocation.reference_invocation_ref);
    if (!selection) {
      if (this.selections.size >= 128) throw new ReferenceCacheError("reference_reader_busy");
      selection = {
        expires: Date.parse(invocation.expires_at),
        sources: this.options.list(invocation),
        admitted: new Map(),
        resolutions: new Map(),
        authorization: new ReferenceAuthorizationWait(this.options.authorizationStatus),
      };
      this.selections.set(invocation.reference_invocation_ref, selection);
      const created = selection;
      selection.sources.catch(() => {
        if (this.selections.get(invocation.reference_invocation_ref) === created)
          this.selections.delete(invocation.reference_invocation_ref);
      });
    }
    const sources = await selection.sources;
    return [
      ...new Map(
        [...sources, ...selection.admitted.values()].map((source) => [source.source_ref, source]),
      ).values(),
    ];
  }

  /** Explicit, authenticated admission does not replace any previously observed version. */
  async resolve(
    invocation: ReferenceInvocation,
    url: string,
  ): Promise<ExternalReferenceDescriptor> {
    if (!this.options.resolve) throw new ReferenceCacheError("reference_resolve_unavailable");
    await this.list(invocation);
    const selection = this.selections.get(invocation.reference_invocation_ref)!;
    if (selection.expires <= Date.now())
      throw new ReferenceCacheError("reference_invocation_expired");
    const existing = selection.resolutions.get(url);
    if (existing) return existing;
    if (selection.resolutions.size >= 32)
      throw new ReferenceCacheError("reference_resolution_limit_reached");
    const operation = selection.authorization
      .run(invocation, () => this.options.resolve!(url, invocation))
      .then((source) => {
        if (selection.expires <= Date.now())
          throw new ReferenceCacheError("reference_invocation_expired");
        selection.admitted.set(source.source_ref, source);
        return source;
      })
      .catch((error: unknown) => {
        selection.resolutions.delete(url);
        throw error;
      });
    selection.resolutions.set(url, operation);
    return operation;
  }

  async read(invocation: ReferenceInvocation, sourceRef: string) {
    const sources = await this.list(invocation);
    if (!sources.some((source) => source.source_ref === sourceRef))
      throw new ReferenceCacheError("reference_source_not_selected");
    this.cache ??= this.options.createCache();
    const result = await this.cache.acquire({
      sourceRef,
      invocationRef: invocation.reference_invocation_ref,
      expiresAt: Date.parse(invocation.expires_at),
      fetch: () =>
        this.selections
          .get(invocation.reference_invocation_ref)!
          .authorization.run(invocation, () => this.options.read(sourceRef, invocation)),
    });
    this.options.recordRead(invocation, result.copy);
    return result;
  }
}
