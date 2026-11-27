import { createHash, randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Value } from "@sinclair/typebox/value";
import {
  createIdempotencyKey,
  createPrefixedId,
  createProjectId,
  ID_PREFIXES,
  isPrefixedId,
} from "@tutti/shared/ids";
import {
  HostDelegationProjectionSchema,
  PROJECT_TRIAL_POLICY,
  type HostDelegationProjection,
  type PrepareProjectAuthority,
  type ManagedProjectBootstrap,
  type NativeCreationProof,
} from "@tutti/shared/schemas/internal";
import {
  ensureManagedPrivateRoot,
  isWithin,
  ManagedLocalStateError,
  ManagedPrivateStore,
} from "./private-store.js";
import {
  parseInstallation,
  parseJournal,
  NativeProjectPointerSchema,
  type CreationJournal,
  type Installation,
} from "./records.js";

const DRAFT_TTL_MS = 10 * 60_000;
const secret = () => randomBytes(32).toString("base64url");
const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

export function managedRelayOrigin(input: string): string {
  try {
    const url = new URL(input);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))
      )
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new ManagedLocalStateError("managed_relay_origin_invalid");
  }
}

function originDirectory(tuttiHome: string, relayUrl: string) {
  return join(
    tuttiHome,
    "credentials",
    "managed",
    createHash("sha256").update(managedRelayOrigin(relayUrl)).digest("hex"),
  );
}

// BYOK reads do not create a managed installation, journal or mutex.
export function readNativeManagedProjectPointer(options: {
  tuttiHome: string;
  relayUrl: string;
  projectId: string;
}) {
  if (!isPrefixedId(options.projectId, ID_PREFIXES.project))
    throw new ManagedLocalStateError("managed_project_id_invalid");
  let origin: string;
  try {
    origin = new URL(options.relayUrl).origin;
  } catch {
    return null;
  }
  if (
    !existsSync(
      join(originDirectory(options.tuttiHome, origin), `project-${options.projectId}.json`),
    )
  )
    return null;
  const state = new NativeManagedState(options);
  const pointer = state.projectPointer(options.projectId);
  return pointer ? { state, pointer } : null;
}

export function findNativeManagedProject(options: {
  tuttiHome: string;
  relayUrl: string;
  projectId: string;
}) {
  const saved = readNativeManagedProjectPointer(options);
  if (!saved) return null;
  const journal = saved.state.activeProject(options.projectId);
  return journal ? { state: saved.state, journal } : null;
}

export class NativeManagedState {
  readonly origin: string;
  private readonly files: ManagedPrivateStore;

  constructor(options: { tuttiHome: string; relayUrl: string }) {
    this.origin = managedRelayOrigin(options.relayUrl);
    this.files = new ManagedPrivateStore(
      ensureManagedPrivateRoot(
        options.tuttiHome,
        createHash("sha256").update(this.origin).digest("hex"),
      ),
    );
  }

  installation(now = new Date()): Installation {
    return this.files.transaction(() => {
      const saved = this.files.read("installation.json");
      if (saved !== null) return parseInstallation(saved, this.origin);
      const value: Installation = {
        version: 1,
        relay_origin: this.origin,
        installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
        secret: secret(),
        created_at: now.toISOString(),
      };
      this.files.write("installation.json", value, true);
      return parseInstallation(this.files.read("installation.json"), this.origin);
    });
  }

  createDraft(options: {
    workspaceRoot: string;
    displayName: string;
    description?: string;
    surface: "standalone" | "feishu";
    requestRef?: string;
    projectId?: string;
    existing?: { relayProjectRef: string; hostSecret: string; previousRequestRef?: string };
    now?: Date;
  }): CreationJournal {
    const now = options.now ?? new Date();
    let workspace: string;
    try {
      workspace = realpathSync(options.workspaceRoot);
    } catch {
      throw new ManagedLocalStateError("managed_workspace_unavailable");
    }
    if (isWithin(workspace, this.files.root) || isWithin(this.files.root, workspace))
      throw new ManagedLocalStateError("managed_state_in_workspace");
    const installation = this.installation(now);
    const requestRef = options.requestRef ?? createIdempotencyKey();
    const name = this.journalName(requestRef);
    return this.files.transaction(() => {
      const saved = this.files.read(name);
      if (saved !== null) {
        const record = this.readJournal(requestRef);
        if (
          record.workspace_root !== workspace ||
          record.display_name !== options.displayName ||
          record.description !== options.description ||
          record.surface !== options.surface ||
          (options.projectId !== undefined && record.project_id !== options.projectId) ||
          record.existing_relay_project_ref !== options.existing?.relayProjectRef ||
          record.previous_request_ref !== options.existing?.previousRequestRef ||
          (options.existing !== undefined &&
            record.host_registration_secret !== options.existing.hostSecret) ||
          record.installation_ref !== installation.installation_ref
        )
          throw new ManagedLocalStateError("managed_creation_mismatch");
        return record;
      }
      const record = parseJournal(
        {
          version: 2,
          request_ref: requestRef,
          project_id: options.projectId ?? createProjectId(),
          relay_origin: this.origin,
          installation_ref: installation.installation_ref,
          workspace_root: workspace,
          display_name: options.displayName,
          ...(options.description === undefined ? {} : { description: options.description }),
          surface: options.surface,
          ...(options.existing === undefined
            ? {}
            : {
                existing_relay_project_ref: options.existing.relayProjectRef,
                ...(options.existing.previousRequestRef === undefined
                  ? {}
                  : { previous_request_ref: options.existing.previousRequestRef }),
              }),
          handoff_token: secret(),
          host_registration_secret: options.existing?.hostSecret ?? secret(),
          created_at: now.toISOString(),
          expires_at: new Date(now.getTime() + DRAFT_TTL_MS).toISOString(),
          state: "awaiting_authorization",
        },
        this.origin,
        requestRef,
      );
      this.files.write(name, record, true);
      return record;
    });
  }

  read(requestRef: string): CreationJournal {
    return this.files.transaction(() => this.readJournal(requestRef));
  }

  // Called only inside the private-store mutex. Upgrade metadata atomically;
  // never rotate proofs, extend consent or restore revoked runtime credentials.
  private readJournal(requestRef: string): CreationJournal {
    const name = this.journalName(requestRef);
    const saved = this.files.read(name);
    const row = parseJournal(saved, this.origin, requestRef);
    if (saved && typeof saved === "object" && "version" in saved && saved.version === 1)
      this.files.write(name, row);
    return row;
  }

  attachProject(requestRef: string, now = new Date()): CreationJournal {
    this.bootstrap(requestRef, now);
    return this.files.transaction(() => {
      const row = this.readJournal(requestRef);
      const name = `project-${row.project_id}.json`;
      const old = this.files.read(name);
      if (
        old !== null &&
        (!Value.Check(NativeProjectPointerSchema, old) ||
          old.project_id !== row.project_id ||
          (old.disabled && old.request_ref === requestRef) ||
          (old.request_ref !== requestRef && old.request_ref !== row.previous_request_ref))
      )
        throw new ManagedLocalStateError("managed_project_binding_conflict");
      if (
        old === null ||
        (Value.Check(NativeProjectPointerSchema, old) && old.request_ref !== requestRef)
      )
        this.files.write(
          name,
          { version: 1, project_id: row.project_id, request_ref: requestRef },
          old === null,
        );
      return row;
    });
  }

  project(projectId: string): CreationJournal {
    const journal = this.activeProject(projectId);
    if (!journal) throw new ManagedLocalStateError("managed_project_binding_invalid");
    return journal;
  }

  activeProject(projectId: string): CreationJournal | null {
    if (!isPrefixedId(projectId, ID_PREFIXES.project))
      throw new ManagedLocalStateError("managed_project_id_invalid");
    return this.files.transaction(() => {
      const pointer = this.files.read(`project-${projectId}.json`);
      if (pointer === null) return null;
      if (!Value.Check(NativeProjectPointerSchema, pointer) || pointer.project_id !== projectId)
        throw new ManagedLocalStateError("managed_project_binding_invalid");
      if (pointer.disabled) return null;
      const row = this.readJournal(pointer.request_ref);
      if (row.project_id !== projectId || (row.state !== "validated" && row.state !== "registered"))
        throw new ManagedLocalStateError("managed_project_binding_invalid");
      return row;
    });
  }

  projectPointer(projectId: string) {
    if (!isPrefixedId(projectId, ID_PREFIXES.project))
      throw new ManagedLocalStateError("managed_project_id_invalid");
    return this.files.transaction(() => {
      const pointer = this.files.read(`project-${projectId}.json`);
      if (pointer === null) return null;
      if (!Value.Check(NativeProjectPointerSchema, pointer) || pointer.project_id !== projectId)
        throw new ManagedLocalStateError("managed_project_binding_invalid");
      return pointer;
    });
  }

  // Final cutover after validated BYOK files are durable. Keep old proof and
  // lease journals for auditing; a stale managed launch cannot reactivate them.
  disableProject(projectId: string, expectedRequestRef: string) {
    this.files.transaction(() => {
      const pointer = this.files.read(`project-${projectId}.json`);
      if (
        !Value.Check(NativeProjectPointerSchema, pointer) ||
        pointer.project_id !== projectId ||
        pointer.request_ref !== expectedRequestRef
      )
        throw new ManagedLocalStateError("managed_project_binding_conflict");
      this.files.write(`project-${projectId}.json`, { ...pointer, disabled: true });
    });
  }

  preparationBody(requestRef: string): PrepareProjectAuthority {
    const row = this.read(requestRef),
      installation = this.installation();
    if (row.installation_ref !== installation.installation_ref)
      throw new ManagedLocalStateError("managed_installation_changed");
    return {
      request_ref: row.request_ref,
      project_id: row.project_id,
      surface: row.surface,
      ...(row.existing_relay_project_ref === undefined
        ? {}
        : { existing_relay_project_ref: row.existing_relay_project_ref }),
      installation_ref: row.installation_ref,
      installation_secret_hash: hash(installation.secret),
      handoff_token_hash: hash(row.handoff_token),
      host_registration_secret_hash: hash(row.host_registration_secret),
      trial_consent: PROJECT_TRIAL_POLICY,
      expires_before: row.expires_at,
    };
  }

  proof(requestRef: string): NativeCreationProof {
    const row = this.read(requestRef),
      installation = this.installation();
    if (row.installation_ref !== installation.installation_ref)
      throw new ManagedLocalStateError("managed_installation_changed");
    return {
      request_ref: row.request_ref,
      project_id: row.project_id,
      installation_ref: row.installation_ref,
      installation_secret: installation.secret,
      handoff_token: row.handoff_token,
      host_registration_secret: row.host_registration_secret,
    };
  }

  // Only native, Relay-verified responses may call these transitions. Browser input is not evidence.
  prepared(
    requestRef: string,
    receipt: {
      creation_ref: string;
      project_id: string;
      installation_ref: string;
      surface: string;
      expires_at: string;
    },
    now = new Date(),
  ): CreationJournal {
    return this.update(requestRef, (row) => {
      if (
        row.project_id !== receipt.project_id ||
        row.installation_ref !== receipt.installation_ref ||
        row.surface !== receipt.surface ||
        !Number.isFinite(Date.parse(receipt.expires_at)) ||
        Date.parse(receipt.expires_at) > Date.parse(row.expires_at)
      )
        throw new ManagedLocalStateError("managed_preparation_mismatch");
      if (row.state !== "awaiting_authorization") {
        if (row.creation_ref !== receipt.creation_ref)
          throw new ManagedLocalStateError("managed_preparation_mismatch");
        return row;
      }
      if (receipt.expires_at <= now.toISOString())
        throw new ManagedLocalStateError("managed_preparation_expired");
      return {
        ...row,
        state: "prepared",
        creation_ref: receipt.creation_ref,
        expires_at: receipt.expires_at,
      };
    });
  }

  validation(
    requestRef: string,
    outcome: "validated" | "validation_unknown" | "validation_failed",
  ): CreationJournal {
    return this.update(requestRef, (row) => {
      if (row.state === "registered" || row.state === "validated") return row;
      if (row.state === "validation_failed") {
        if (outcome !== row.state) throw new ManagedLocalStateError("managed_validation_conflict");
        return row;
      }
      if (row.state !== "prepared" && row.state !== "validation_unknown")
        throw new ManagedLocalStateError("managed_creation_not_prepared");
      return { ...row, state: outcome };
    });
  }

  bootstrap(requestRef: string, now = new Date()): ManagedProjectBootstrap {
    const row = this.read(requestRef),
      installation = this.installation();
    if (
      (row.state !== "validated" && row.state !== "registered") ||
      (row.state !== "registered" && row.expires_at <= now.toISOString())
    )
      throw new ManagedLocalStateError("managed_creation_not_validated");
    if (row.installation_ref !== installation.installation_ref)
      throw new ManagedLocalStateError("managed_installation_changed");
    return {
      kind: "managed_project_authority_v2",
      creation_ref: row.creation_ref,
      installation_ref: installation.installation_ref,
      installation_secret: installation.secret,
      handoff_token: row.handoff_token,
    };
  }

  registered(requestRef: string, authority: HostDelegationProjection): CreationJournal {
    return this.update(requestRef, (row) => {
      if (
        !Value.Check(HostDelegationProjectionSchema, authority) ||
        authority.installation_ref !== row.installation_ref ||
        (row.existing_relay_project_ref !== undefined &&
          authority.relay_project_ref !== row.existing_relay_project_ref)
      )
        throw new ManagedLocalStateError("managed_registration_mismatch");
      if (row.state === "registered") {
        if (
          row.authority.delegation_ref !== authority.delegation_ref ||
          row.authority.grant_ref !== authority.grant_ref ||
          row.authority.relay_project_ref !== authority.relay_project_ref
        )
          throw new ManagedLocalStateError("managed_registration_mismatch");
        return row;
      }
      if (row.state !== "validated")
        throw new ManagedLocalStateError("managed_creation_not_validated");
      return { ...row, state: "registered", authority };
    });
  }

  private update(
    requestRef: string,
    change: (row: CreationJournal) => CreationJournal,
  ): CreationJournal {
    return this.files.transaction(() => {
      const name = this.journalName(requestRef);
      const row = parseJournal(this.files.read(name), this.origin, requestRef);
      const updated = parseJournal(change(row), this.origin, requestRef);
      this.files.write(name, updated);
      return updated;
    });
  }
  private journalName(requestRef: string): string {
    if (!isPrefixedId(requestRef, ID_PREFIXES.idempotency))
      throw new ManagedLocalStateError("managed_request_ref_invalid");
    return `${requestRef}.json`;
  }
}
