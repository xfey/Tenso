import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  createProjectSurfaceProfile,
  isProjectSurfaceProfile,
  type ProjectSurface,
  type ProjectSurfaceProfile,
} from "@tutti/shared/domain";
import { ID_PREFIXES, isPrefixedId, type ProjectId, type RelayProjectRef } from "@tutti/shared/ids";

import { LaunchError } from "./errors.js";

export type MachineProjectBindingRecord = {
  project_id: ProjectId;
  surface_profile: ProjectSurfaceProfile;
  workspace_root: string;
  local_store_root: string;
  display_name_snapshot?: string;
  relay_project_ref?: RelayProjectRef;
  relay_url?: string;
  host_registration_secret_ref?: string;
  created_at?: string;
  updated_at: string;
};

export type HostRegistrationSecretFile = {
  kind: "host_registration_secret_v1";
  project_id: ProjectId;
  secret: string;
  created_at: string;
  updated_at: string;
};

export type FeishuOwnerAccountHandoffFile = {
  kind: "feishu_owner_account_handoff_v1";
  project_id: ProjectId;
  token: string;
  created_at: string;
  expires_at: string;
};

export type MachineRuntimeEndpointRecord = {
  project_id: ProjectId;
  pid: number;
  base_url: string;
  token: string;
  workspace_root: string;
  updated_at: string;
};

export type EnsureMachineProjectBindingOptions = {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  displayNameSnapshot?: string;
  relayUrl?: string;
  surface?: ProjectSurface;
  // Native-only creation reservation. Never accepted from browser / CLI arguments.
  reservedHostSecret?: string;
  allowWorkspaceRootTakeover?: boolean;
  now?: () => Date;
};

export type MachineProjectBindingResult = {
  binding: MachineProjectBindingRecord;
  binding_path: string;
  host_registration_secret_ref: string;
  host_registration_secret_created: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ensurePrivateDirectory(directoryPath: string): void {
  mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
  chmodSync(directoryPath, 0o700);
}

function writePrivateJsonFile(filePath: string, value: unknown): void {
  ensurePrivateDirectory(dirname(filePath));
  const tempPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, filePath);
  chmodSync(filePath, 0o600);
}

type JsonFileReadResult = { kind: "missing" } | { kind: "loaded"; value: unknown };

function readJsonFile(filePath: string): JsonFileReadResult {
  if (!existsSync(filePath)) {
    return { kind: "missing" };
  }

  return { kind: "loaded", value: JSON.parse(readFileSync(filePath, "utf8")) as unknown };
}

export function getProjectLocalStoreRoot(tuttiHome: string, projectId: ProjectId): string {
  return join(tuttiHome, "projects", projectId);
}

export function getMachineProjectBindingPath(tuttiHome: string, projectId: ProjectId): string {
  return join(getProjectLocalStoreRoot(tuttiHome, projectId), "binding.json");
}

export function getMachineRuntimeEndpointPath(tuttiHome: string, projectId: ProjectId): string {
  return join(getProjectLocalStoreRoot(tuttiHome, projectId), "runtime", "endpoint.json");
}

export function getHostLogFilePath(tuttiHome: string): string {
  return join(tuttiHome, "logs", "host.log");
}

export function ensureHostLogFile(logFilePath: string): void {
  ensurePrivateDirectory(dirname(logFilePath));
  const fileDescriptor = openSync(logFilePath, "a", 0o600);
  closeSync(fileDescriptor);
  chmodSync(logFilePath, 0o600);
}

export function appendHostLogLine(logFilePath: string, line: string): void {
  ensureHostLogFile(logFilePath);
  appendFileSync(logFilePath, `${line}\n`, { encoding: "utf8", mode: 0o600 });
}

export function createHostRegistrationSecretRef(projectId: ProjectId): string {
  return `host_registration:${projectId}`;
}

export function getHostRegistrationSecretPath(tuttiHome: string, projectId: ProjectId): string {
  return join(tuttiHome, "credentials", "host-registration", `${projectId}.json`);
}

export function getFeishuOwnerAccountHandoffPath(tuttiHome: string, projectId: ProjectId): string {
  return join(tuttiHome, "credentials", "feishu-owner-handoffs", `${projectId}.json`);
}

export function writeFeishuOwnerAccountHandoff(options: {
  tuttiHome: string;
  projectId: ProjectId;
  token: string;
  expiresAt: string;
  now?: Date;
}): void {
  const now = options.now ?? new Date();
  if (
    !/^[A-Za-z0-9_-]{32,128}$/u.test(options.token) ||
    Number.isNaN(Date.parse(options.expiresAt)) ||
    Date.parse(options.expiresAt) <= now.getTime()
  ) {
    throw new LaunchError(
      "relay_registration_failed",
      "The private Feishu Owner account handoff is invalid or expired",
      "Return through the Local Console account gate, then launch the Feishu project again.",
    );
  }
  const value: FeishuOwnerAccountHandoffFile = {
    kind: "feishu_owner_account_handoff_v1",
    project_id: options.projectId,
    token: options.token,
    created_at: now.toISOString(),
    expires_at: options.expiresAt,
  };
  writePrivateJsonFile(
    getFeishuOwnerAccountHandoffPath(options.tuttiHome, options.projectId),
    value,
  );
}

export function readFeishuOwnerAccountHandoff(
  tuttiHome: string,
  projectId: ProjectId,
  now: Date = new Date(),
): FeishuOwnerAccountHandoffFile | null {
  const filePath = getFeishuOwnerAccountHandoffPath(tuttiHome, projectId);
  const readResult = readJsonFile(filePath);
  if (readResult.kind === "missing") {
    return null;
  }
  const raw = readResult.value;
  if (
    !isRecord(raw) ||
    raw.kind !== "feishu_owner_account_handoff_v1" ||
    raw.project_id !== projectId ||
    typeof raw.token !== "string" ||
    !/^[A-Za-z0-9_-]{32,128}$/u.test(raw.token) ||
    typeof raw.created_at !== "string" ||
    Number.isNaN(Date.parse(raw.created_at)) ||
    typeof raw.expires_at !== "string" ||
    Number.isNaN(Date.parse(raw.expires_at))
  ) {
    throw new LaunchError(
      "relay_registration_failed",
      "The private Feishu Owner account handoff file is invalid",
      "Return through the Local Console account gate, then launch the Feishu project again.",
    );
  }
  if (Date.parse(raw.expires_at) <= now.getTime()) {
    unlinkSync(filePath);
    return null;
  }
  return {
    kind: raw.kind,
    project_id: raw.project_id,
    token: raw.token,
    created_at: raw.created_at,
    expires_at: raw.expires_at,
  };
}

export function deleteFeishuOwnerAccountHandoff(tuttiHome: string, projectId: ProjectId): void {
  rmSync(getFeishuOwnerAccountHandoffPath(tuttiHome, projectId), { force: true });
}

export function createHostRegistrationSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function createMachineRuntimeEndpointToken(): string {
  return randomBytes(32).toString("base64url");
}

export function readMachineProjectBinding(
  tuttiHome: string,
  projectId: ProjectId,
): MachineProjectBindingRecord | null {
  const readResult = readJsonFile(getMachineProjectBindingPath(tuttiHome, projectId));
  if (readResult.kind === "missing") {
    return null;
  }

  const raw = readResult.value;
  if (
    !isRecord(raw) ||
    raw.project_id !== projectId ||
    typeof raw.workspace_root !== "string" ||
    typeof raw.local_store_root !== "string" ||
    typeof raw.updated_at !== "string" ||
    (raw.display_name_snapshot !== undefined &&
      (typeof raw.display_name_snapshot !== "string" || raw.display_name_snapshot.trim() === "")) ||
    (raw.relay_project_ref !== undefined &&
      (typeof raw.relay_project_ref !== "string" ||
        !isPrefixedId(raw.relay_project_ref, ID_PREFIXES.relayProject))) ||
    (raw.host_registration_secret_ref !== undefined &&
      typeof raw.host_registration_secret_ref !== "string") ||
    (raw.relay_url !== undefined &&
      (typeof raw.relay_url !== "string" || raw.relay_url.trim() === "")) ||
    (raw.created_at !== undefined && typeof raw.created_at !== "string") ||
    (raw.surface_profile !== undefined && !isProjectSurfaceProfile(raw.surface_profile))
  ) {
    throw new LaunchError(
      "project_identity_conflict",
      "Machine-local project binding is invalid or conflicts with the Git config project identity",
      "Inspect or remove the project binding under TUTTI_HOME after confirming it is not needed.",
    );
  }

  const binding: MachineProjectBindingRecord = {
    project_id: raw.project_id,
    surface_profile:
      raw.surface_profile === undefined ? createProjectSurfaceProfile() : raw.surface_profile,
    workspace_root: raw.workspace_root,
    local_store_root: raw.local_store_root,
    updated_at: raw.updated_at,
  };

  if (raw.display_name_snapshot !== undefined) {
    binding.display_name_snapshot = raw.display_name_snapshot;
  }
  if (raw.relay_project_ref !== undefined) {
    binding.relay_project_ref = raw.relay_project_ref;
  }
  if (raw.relay_url !== undefined) {
    binding.relay_url = raw.relay_url;
  }
  if (raw.host_registration_secret_ref !== undefined) {
    binding.host_registration_secret_ref = raw.host_registration_secret_ref;
  }
  if (raw.created_at !== undefined) {
    binding.created_at = raw.created_at;
  }

  return binding;
}

export function readMachineRuntimeEndpoint(
  tuttiHome: string,
  projectId: ProjectId,
): MachineRuntimeEndpointRecord | null {
  const readResult = readJsonFile(getMachineRuntimeEndpointPath(tuttiHome, projectId));
  if (readResult.kind === "missing") {
    return null;
  }

  const raw = readResult.value;
  if (
    !isRecord(raw) ||
    raw.project_id !== projectId ||
    typeof raw.pid !== "number" ||
    !Number.isInteger(raw.pid) ||
    typeof raw.base_url !== "string" ||
    typeof raw.token !== "string" ||
    raw.token.trim() === "" ||
    typeof raw.workspace_root !== "string" ||
    typeof raw.updated_at !== "string"
  ) {
    throw new LaunchError(
      "existing_server_unhealthy",
      "Machine-local runtime endpoint is invalid",
      "Remove the stale runtime endpoint after confirming no host server is running.",
    );
  }

  return {
    project_id: raw.project_id,
    pid: raw.pid,
    base_url: raw.base_url,
    token: raw.token,
    workspace_root: raw.workspace_root,
    updated_at: raw.updated_at,
  };
}

export function writeMachineRuntimeEndpoint(options: {
  tuttiHome: string;
  projectId: ProjectId;
  pid: number;
  baseUrl: string;
  token?: string;
  workspaceRoot: string;
  now?: () => Date;
}): MachineRuntimeEndpointRecord {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const token = options.token ?? createMachineRuntimeEndpointToken();
  if (token.trim() === "") {
    throw new LaunchError(
      "existing_server_unhealthy",
      "Machine-local runtime endpoint token must be non-empty",
      "Restart the host server so it can write a valid runtime endpoint.",
    );
  }

  const record: MachineRuntimeEndpointRecord = {
    project_id: options.projectId,
    pid: options.pid,
    base_url: options.baseUrl,
    token,
    workspace_root: resolve(options.workspaceRoot),
    updated_at: now,
  };

  writePrivateJsonFile(getMachineRuntimeEndpointPath(options.tuttiHome, options.projectId), record);
  return record;
}

export function deleteMachineRuntimeEndpoint(options: {
  tuttiHome: string;
  projectId: ProjectId;
  expectedToken?: string;
}): boolean {
  const endpointPath = getMachineRuntimeEndpointPath(options.tuttiHome, options.projectId);
  if (!existsSync(endpointPath)) {
    return false;
  }

  if (options.expectedToken !== undefined) {
    const existing = readMachineRuntimeEndpoint(options.tuttiHome, options.projectId);
    if (existing?.token !== options.expectedToken) {
      return false;
    }
  }

  unlinkSync(endpointPath);
  return true;
}

export function deleteMachineProjectLocalState(options: {
  tuttiHome: string;
  projectId: ProjectId;
}): boolean {
  let deleted = false;
  const localStoreRoot = getProjectLocalStoreRoot(options.tuttiHome, options.projectId);
  if (existsSync(localStoreRoot)) {
    rmSync(localStoreRoot, { recursive: true, force: true });
    deleted = true;
  }

  const secretPath = getHostRegistrationSecretPath(options.tuttiHome, options.projectId);
  if (existsSync(secretPath)) {
    unlinkSync(secretPath);
    deleted = true;
  }

  return deleted;
}

export function readHostRegistrationSecret(
  tuttiHome: string,
  projectId: ProjectId,
): HostRegistrationSecretFile {
  const readResult = readJsonFile(getHostRegistrationSecretPath(tuttiHome, projectId));
  if (readResult.kind === "missing") {
    throw new LaunchError(
      "relay_registration_failed",
      "Host registration secret is missing from the machine-local credential store",
      "Run `tenso launch` again so Tenso can recreate the host registration credential.",
    );
  }

  const raw = readResult.value;
  if (
    !isRecord(raw) ||
    raw.kind !== "host_registration_secret_v1" ||
    raw.project_id !== projectId ||
    typeof raw.secret !== "string" ||
    raw.secret.trim() === "" ||
    typeof raw.created_at !== "string" ||
    typeof raw.updated_at !== "string"
  ) {
    throw new LaunchError(
      "relay_registration_failed",
      "Host registration secret file is invalid",
      "Remove the invalid host registration credential only after confirming this host should be re-registered.",
    );
  }

  return {
    kind: "host_registration_secret_v1",
    project_id: raw.project_id,
    secret: raw.secret,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

export function updateMachineProjectRelayBinding(options: {
  tuttiHome: string;
  projectId: ProjectId;
  relayProjectRef: RelayProjectRef;
  now?: () => Date;
}): MachineProjectBindingRecord {
  const existing = readMachineProjectBinding(options.tuttiHome, options.projectId);
  if (existing === null) {
    throw new LaunchError(
      "relay_registration_failed",
      "Machine-local project binding is missing after Relay registration",
      "Run `tenso launch` again from the project workspace.",
    );
  }

  const binding: MachineProjectBindingRecord = {
    ...existing,
    relay_project_ref: options.relayProjectRef,
    updated_at: (options.now ?? (() => new Date()))().toISOString(),
  };

  writePrivateJsonFile(getMachineProjectBindingPath(options.tuttiHome, options.projectId), binding);
  return binding;
}

export function updateMachineProjectDisplayNameSnapshot(options: {
  tuttiHome: string;
  projectId: ProjectId;
  displayName: string;
  now?: () => Date;
}): MachineProjectBindingRecord {
  const existing = readMachineProjectBinding(options.tuttiHome, options.projectId);
  if (existing === null) {
    throw new LaunchError(
      "project_identity_conflict",
      "Machine-local project binding is missing while updating its display name",
      "Run `tenso launch` again from the project workspace.",
    );
  }

  const displayName = options.displayName.trim();
  if (displayName === "") {
    throw new LaunchError(
      "project_identity_conflict",
      "Machine-local project display name snapshot must be non-empty",
      "Use a non-empty project display name.",
    );
  }

  const binding: MachineProjectBindingRecord = {
    ...existing,
    display_name_snapshot: displayName,
    updated_at: (options.now ?? (() => new Date()))().toISOString(),
  };
  writePrivateJsonFile(getMachineProjectBindingPath(options.tuttiHome, options.projectId), binding);
  return binding;
}

function ensureHostRegistrationSecret(
  tuttiHome: string,
  projectId: ProjectId,
  now: () => Date,
  reservedSecret?: string,
): { ref: string; created: boolean; createdAt: string } {
  const secretPath = getHostRegistrationSecretPath(tuttiHome, projectId);
  const ref = createHostRegistrationSecretRef(projectId);
  if (existsSync(secretPath)) {
    const existing = readHostRegistrationSecret(tuttiHome, projectId);
    if (reservedSecret !== undefined && existing.secret !== reservedSecret)
      throw reservedIdentityConflict();
    return {
      ref,
      created: false,
      createdAt: existing.created_at,
    };
  }

  const timestamp = now().toISOString();
  const secretFile: HostRegistrationSecretFile = {
    kind: "host_registration_secret_v1",
    project_id: projectId,
    secret: reservedSecret ?? createHostRegistrationSecret(),
    created_at: timestamp,
    updated_at: timestamp,
  };
  // Publish a complete file exclusively; racing creation must never replace a proof
  // already reserved or registered by another process.
  ensurePrivateDirectory(dirname(secretPath));
  const temporary = `${secretPath}.${randomBytes(12).toString("hex")}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(secretFile)}\n`, "utf8");
    fsyncSync(fd);
    try {
      linkSync(temporary, secretPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = readHostRegistrationSecret(tuttiHome, projectId);
      if (reservedSecret !== undefined && existing.secret !== reservedSecret)
        throw reservedIdentityConflict();
      return { ref, created: false, createdAt: existing.created_at };
    }
  } finally {
    closeSync(fd);
    unlinkSync(temporary);
  }

  return { ref, created: true, createdAt: timestamp };
}

function reservedIdentityConflict() {
  return new LaunchError(
    "project_identity_conflict",
    "The native creation reservation conflicts with this project's local identity",
    "Keep the existing project unchanged and reconcile its native creation record.",
  );
}

// Read-only preflight, before any Git bootstrap, adoption or credential write.
export function assertReservedMachineProjectIdentity(options: {
  tuttiHome: string;
  projectId: ProjectId;
  workspaceRoot: string;
  relayUrl: string;
  surface: ProjectSurface;
  hostSecret: string;
}): void {
  if (
    !isPrefixedId(options.projectId, ID_PREFIXES.project) ||
    !/^[A-Za-z0-9_-]{43}$/u.test(options.hostSecret)
  )
    throw reservedIdentityConflict();
  const binding = readMachineProjectBinding(options.tuttiHome, options.projectId);
  if (
    binding !== null &&
    (binding.workspace_root !== resolve(options.workspaceRoot) ||
      binding.surface_profile.kind !== options.surface ||
      binding.relay_url !== options.relayUrl)
  )
    throw reservedIdentityConflict();
  if (
    existsSync(getHostRegistrationSecretPath(options.tuttiHome, options.projectId)) &&
    readHostRegistrationSecret(options.tuttiHome, options.projectId).secret !== options.hostSecret
  )
    throw reservedIdentityConflict();
}

export function ensureMachineProjectBinding(
  options: EnsureMachineProjectBindingOptions,
): MachineProjectBindingResult {
  const now = options.now ?? (() => new Date());
  const workspaceRoot = resolve(options.workspaceRoot);
  const localStoreRoot = getProjectLocalStoreRoot(options.tuttiHome, options.projectId);
  const bindingPath = getMachineProjectBindingPath(options.tuttiHome, options.projectId);
  const existing = readMachineProjectBinding(options.tuttiHome, options.projectId);
  const requestedSurface = options.surface ?? existing?.surface_profile.kind ?? "standalone";

  if (existing !== null && existing.surface_profile.kind !== requestedSurface) {
    throw new LaunchError(
      "project_surface_conflict",
      `This project is already configured for the ${existing.surface_profile.kind} collaboration surface`,
      "Use the existing project surface. Surface migration requires a separate explicit migration flow.",
    );
  }

  if (
    existing !== null &&
    resolve(existing.workspace_root) !== workspaceRoot &&
    options.allowWorkspaceRootTakeover !== true
  ) {
    throw new LaunchError(
      "project_identity_conflict",
      "This project is already bound to a different workspace root on this machine",
      "Use the future takeover flow, or remove the stale binding only after verifying no host server is running.",
    );
  }

  if (options.reservedHostSecret !== undefined) {
    assertReservedMachineProjectIdentity({
      tuttiHome: options.tuttiHome,
      projectId: options.projectId,
      workspaceRoot,
      relayUrl: options.relayUrl ?? "",
      surface: requestedSurface,
      hostSecret: options.reservedHostSecret,
    });
  }
  const secret = ensureHostRegistrationSecret(
    options.tuttiHome,
    options.projectId,
    now,
    options.reservedHostSecret,
  );
  const binding: MachineProjectBindingRecord = {
    project_id: options.projectId,
    surface_profile: createProjectSurfaceProfile(requestedSurface),
    workspace_root: workspaceRoot,
    local_store_root: localStoreRoot,
    host_registration_secret_ref: existing?.host_registration_secret_ref ?? secret.ref,
    created_at: existing?.created_at ?? secret.createdAt,
    updated_at: now().toISOString(),
  };

  const displayNameSnapshot = options.displayNameSnapshot?.trim();
  if (displayNameSnapshot !== undefined && displayNameSnapshot !== "") {
    binding.display_name_snapshot = displayNameSnapshot;
  } else if (existing?.display_name_snapshot !== undefined) {
    binding.display_name_snapshot = existing.display_name_snapshot;
  }
  if (existing?.relay_project_ref !== undefined) {
    binding.relay_project_ref = existing.relay_project_ref;
  }
  const relayUrl = options.relayUrl?.trim();
  if (relayUrl !== undefined && relayUrl !== "") {
    binding.relay_url = relayUrl;
  } else if (existing?.relay_url !== undefined) {
    binding.relay_url = existing.relay_url;
  }

  writePrivateJsonFile(bindingPath, binding);

  return {
    binding,
    binding_path: bindingPath,
    host_registration_secret_ref: binding.host_registration_secret_ref ?? secret.ref,
    host_registration_secret_created: secret.created,
  };
}
