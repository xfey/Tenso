import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { Value } from "@sinclair/typebox/value";
import { authorizeNativeModelRuntime, NativeAuthorityTransportError } from "@tutti/relay-client";
import { createIdempotencyKey, createPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import type {
  ManagedProviderCredential,
  HostDelegationProjection,
} from "@tutti/shared/schemas/internal";
import {
  ensureManagedPrivateRoot,
  ManagedPrivateStore,
  ManagedLocalStateError,
} from "./private-store.js";
import { NativeModelControlClient, ManagedControlError } from "./model-control-client.js";
import {
  ModelSessionOwnerSchema,
  parseNativeModelSession,
  readyModelSession,
  type NativeModelSession,
  type ModelSessionOwner,
} from "./runtime-records.js";
import { NativeManagedState, managedRelayOrigin } from "./state.js";

export type ManagedRuntimeObservation = {
  stage:
    | "credential_ready"
    | "credential_revoked"
    | "credential_revoke_pending"
    | "managed_selection_failed"
    | "managed_invocation_failed";
  session_ref?: string;
  credential_ref?: string;
  reason_code?: string;
  request_id?: string;
};
export type ManagedInvocationAccess = {
  provider: ManagedProviderCredential;
  route_ref: string;
  session_ref: string;
  delegation_ref: string;
  credential_ref: string;
};

export class NativeManagedRuntime {
  private readonly files: ManagedPrivateStore;
  private readonly state: NativeManagedState;
  private readonly client: NativeModelControlClient;
  private readonly now: () => Date;
  constructor(
    private readonly options: {
      tuttiHome: string;
      relayUrl: string;
      projectId: string;
      fetchImpl?: typeof fetch;
      now?: () => Date;
      observe?: (event: ManagedRuntimeObservation) => void;
    },
  ) {
    this.state = new NativeManagedState(options);
    this.files = new ManagedPrivateStore(
      ensureManagedPrivateRoot(
        options.tuttiHome,
        createHash("sha256").update(this.state.origin).digest("hex"),
      ),
    );
    this.now = options.now ?? (() => new Date());
    this.client = new NativeModelControlClient({
      authorize: async () => {
        const journal = this.state.project(options.projectId);
        if (journal.state !== "registered")
          throw new ManagedLocalStateError("managed_project_not_registered");
        const authority = await authorizeNativeModelRuntime({
          relayUrl: this.state.origin,
          body: {
            project_id: journal.project_id,
            relay_project_ref: journal.authority.relay_project_ref,
            delegation_ref: journal.authority.delegation_ref,
            installation_ref: journal.installation_ref,
            installation_secret: this.state.installation().secret,
            host_registration_secret: journal.host_registration_secret,
          },
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        });
        if (
          authority.delegation_ref !== journal.authority.delegation_ref ||
          authority.expires_at <= Math.floor(this.now().getTime() / 1000)
        )
          throw new ManagedLocalStateError("managed_runtime_authority_mismatch");
        return authority;
      },
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
  }
  private observe(event: ManagedRuntimeObservation) {
    try {
      this.options.observe?.(event);
    } catch {
      /* Diagnostics cannot replay a model call. */
    }
  }

  // Stopped-Host cutover: discard cached keys, retain pending revoke evidence.
  // This must work even when the managed service is unavailable. Remote keys
  // retain their finite TTL; this does not claim remote revocation succeeded.
  retireLocalCredentialCopies() {
    this.files.transaction(() => {
      for (const name of readdirSync(this.files.root)) {
        if (!/^model-[a-f0-9]{64}\.json$/.test(name)) continue;
        const raw = this.files.read(name);
        if (
          !raw ||
          typeof raw !== "object" ||
          !("project_id" in raw) ||
          raw.project_id !== this.options.projectId
        )
          continue;
        const row = parseNativeModelSession(raw);
        if (row.state === "active")
          this.files.write(name, {
            ...readyModelSession(row),
            state: "revoking",
            request_ref: row.request_ref,
            credential: row.credential,
          });
      }
    });
  }
  private name(owner: ModelSessionOwner) {
    if (!Value.Check(ModelSessionOwnerSchema, owner))
      throw new ManagedLocalStateError("managed_session_owner_invalid");
    return `model-${createHash("sha256")
      .update(JSON.stringify([this.options.projectId, owner.kind, owner.ref]))
      .digest("hex")}`;
  }
  private readOrCreate(
    name: string,
    owner: ModelSessionOwner,
    authority: HostDelegationProjection,
    reauthorized: boolean,
  ) {
    return this.files.transaction(() => {
      const saved = this.files.read(`${name}.json`);
      if (saved !== null) {
        const row = parseNativeModelSession(saved);
        if (
          row.project_id !== this.options.projectId ||
          row.owner.kind !== owner.kind ||
          row.owner.ref !== owner.ref ||
          row.installation_ref !== authority.installation_ref
        )
          throw new ManagedLocalStateError("managed_model_session_scope_changed");
        if (
          row.delegation_ref !== authority.delegation_ref ||
          row.grant_ref !== authority.grant_ref
        ) {
          // An explicitly reauthorized native journal is the only entry to a new
          // scope. Relay admits it only after prior installation keys are confirmed
          // revoked. Keep the exact route/provider and durable Task Thread; the old
          // credential and service session are never reused across delegations.
          if (!reauthorized)
            throw new ManagedLocalStateError("managed_model_session_scope_changed");
          const renewed: NativeModelSession = {
            ...readyModelSession(row),
            delegation_ref: authority.delegation_ref,
            grant_ref: authority.grant_ref,
            session_ref: createPrefixedId(ID_PREFIXES.managedSession),
          };
          this.files.write(`${name}.json`, renewed);
          return renewed;
        }
        if (typeof saved === "object" && "version" in saved && saved.version === 1)
          this.files.write(`${name}.json`, row);
        return row;
      }
      const row: NativeModelSession = {
        version: 2,
        project_id: this.options.projectId,
        delegation_ref: authority.delegation_ref,
        grant_ref: authority.grant_ref,
        installation_ref: authority.installation_ref,
        owner,
        session_ref: createPrefixedId(ID_PREFIXES.managedSession),
        state: "ready",
      };
      this.files.write(`${name}.json`, row, true);
      return row;
    });
  }
  private save(name: string, row: NativeModelSession) {
    this.files.transaction(() => {
      this.files.write(`${name}.json`, parseNativeModelSession(row));
    });
    return row;
  }
  private async pin(name: string, row: NativeModelSession) {
    const pin = await this.client.pin(row.session_ref, row.route_ref);
    if (
      pin.session_ref !== row.session_ref ||
      (row.route_ref !== undefined && pin.route_ref !== row.route_ref) ||
      (row.provider_identity !== undefined &&
        (row.provider_identity.model !== pin.provider.model ||
          row.provider_identity.base_url !== pin.provider.base_url))
    )
      throw new ManagedLocalStateError("managed_route_changed");
    this.providerEndpoint(pin.provider.base_url);
    return this.save(name, { ...row, route_ref: pin.route_ref, provider_identity: pin.provider });
  }
  private providerEndpoint(value: string) {
    try {
      const endpoint = new URL(value);
      managedRelayOrigin(endpoint.origin);
      if (
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash ||
        !/^\/v1\/?$/.test(endpoint.pathname)
      )
        throw new Error();
    } catch {
      throw new ManagedLocalStateError("managed_provider_endpoint_invalid");
    }
  }
  // Resolve the immutable route before opening a durable Codex Thread. No key is
  // issued by selection; each later turn obtains its own bounded credential lease.
  async selection(owner: ModelSessionOwner) {
    try {
      const journal = this.state.project(this.options.projectId);
      if (journal.state !== "registered")
        throw new ManagedLocalStateError("managed_project_not_registered");
      const name = this.name(owner),
        unlock = this.files.acquireExecutionLease(name);
      try {
        const row = await this.pin(
          name,
          this.readOrCreate(
            name,
            owner,
            journal.authority,
            journal.previous_request_ref !== undefined,
          ),
        );
        return {
          session_ref: row.session_ref,
          route_ref: row.route_ref!,
          provider: row.provider_identity!,
        };
      } finally {
        unlock();
      }
    } catch (error) {
      this.observe({
        stage: "managed_selection_failed",
        reason_code:
          error instanceof ManagedLocalStateError ||
          error instanceof ManagedControlError ||
          error instanceof NativeAuthorityTransportError
            ? error.code
            : "managed_selection_unavailable",
        ...((error instanceof ManagedControlError ||
          error instanceof NativeAuthorityTransportError) &&
        error.requestId !== undefined
          ? { request_id: error.requestId }
          : {}),
      });
      throw error;
    }
  }
  private async retire(name: string, row: NativeModelSession) {
    if (row.state !== "active" && row.state !== "revoking") return row;
    const pending: NativeModelSession = {
      ...readyModelSession(row),
      state: "revoking",
      request_ref: row.request_ref,
      credential: row.credential,
    };
    this.save(name, pending); // Drop the local key before any revoke I/O.
    const response = await this.client.revoke(row.credential.credential_ref);
    if (
      response.credential.credential_ref !== row.credential.credential_ref ||
      response.credential.session_ref !== row.session_ref ||
      response.credential.state !== "revoked"
    )
      throw new ManagedLocalStateError("managed_revocation_unconfirmed");
    this.observe({
      stage: "credential_revoked",
      session_ref: row.session_ref,
      credential_ref: row.credential.credential_ref,
    });
    return this.save(name, readyModelSession(row));
  }

  // One finite credential lease per bounded provider invocation. Fresh credentials
  // renew automatically on the same pinned session; the model callback is never retried.
  async run<T>(
    owner: ModelSessionOwner,
    maxDurationSeconds: number,
    action: (access: ManagedInvocationAccess) => Promise<T>,
  ): Promise<T> {
    if (
      !Number.isSafeInteger(maxDurationSeconds) ||
      maxDurationSeconds < 1 ||
      maxDurationSeconds > 82_800
    )
      throw new ManagedLocalStateError("managed_invocation_duration_invalid");
    const journal = this.state.project(this.options.projectId);
    if (journal.state !== "registered")
      throw new ManagedLocalStateError("managed_project_not_registered");
    const name = this.name(owner),
      unlock = this.files.acquireExecutionLease(name);
    let row: NativeModelSession | undefined;
    try {
      row = this.readOrCreate(
        name,
        owner,
        journal.authority,
        journal.previous_request_ref !== undefined,
      );
      row = await this.retire(name, row);
      row = await this.pin(name, row);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (row.state === "ready")
          row = this.save(name, { ...row, state: "issuing", request_ref: createIdempotencyKey() });
        if (row.state !== "issuing")
          throw new ManagedLocalStateError("managed_model_session_invalid");
        const requestRef = row.request_ref;
        const result = await this.client.issue(row.session_ref, requestRef);
        if (
          result.credential.session_ref !== row.session_ref ||
          result.credential.device_ref !==
            row.installation_ref.replace(/^host_installation_/, "managed_device_")
        )
          throw new ManagedLocalStateError("managed_credential_scope_mismatch");
        // Store enough metadata to revoke even when delivery or policy checks fail.
        row = this.save(name, {
          ...readyModelSession(row),
          state: "revoking",
          request_ref: row.request_ref,
          credential: result.credential,
        });
        if (result.disposition === "already_issued") {
          row = await this.retire(name, row);
          continue;
        }
        if (
          result.route_ref !== row.route_ref ||
          result.credential.state !== "active" ||
          result.credential.expires_at <=
            Math.floor(this.now().getTime() / 1000) + maxDurationSeconds + 60
        )
          throw new ManagedLocalStateError("managed_credential_policy_invalid");
        this.providerEndpoint(result.provider.base_url);
        if (
          row.provider_identity &&
          (row.provider_identity.model !== result.provider.model ||
            row.provider_identity.base_url !== result.provider.base_url)
        )
          throw new ManagedLocalStateError("managed_route_changed");
        row = this.save(name, {
          ...readyModelSession(row),
          state: "active",
          request_ref: requestRef,
          credential: result.credential,
          provider: result.provider,
          provider_identity: { model: result.provider.model, base_url: result.provider.base_url },
        });
        this.observe({
          stage: "credential_ready",
          session_ref: row.session_ref,
          credential_ref: result.credential.credential_ref,
        });
        return await action({
          provider: result.provider,
          route_ref: result.route_ref,
          session_ref: row.session_ref,
          delegation_ref: row.delegation_ref,
          credential_ref: result.credential.credential_ref,
        });
      }
      throw new ManagedLocalStateError("managed_credential_delivery_unconfirmed");
    } catch (error) {
      if (row)
        this.observe({
          stage: "managed_invocation_failed",
          session_ref: row.session_ref,
          reason_code:
            error instanceof ManagedLocalStateError ? error.code : "managed_invocation_unavailable",
          ...(error instanceof ManagedControlError && error.requestId !== undefined
            ? { request_id: error.requestId }
            : {}),
        });
      throw error;
    } finally {
      try {
        if (row) await this.retire(name, row);
      } catch (error) {
        if (row)
          this.observe({
            stage: "credential_revoke_pending",
            session_ref: row.session_ref,
            reason_code:
              error instanceof ManagedLocalStateError
                ? error.code
                : "managed_revocation_unconfirmed",
          });
      } finally {
        unlock();
      }
    }
  }
}
