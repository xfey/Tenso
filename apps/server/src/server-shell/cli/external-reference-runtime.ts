import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { requestExternalReferences } from "@tutti/relay-client";
import {
  isExternalReferenceList,
  isExternalReferenceReadResult,
  isExternalReferenceDescriptor,
  isReferenceAuthorizationRequired,
  isReferenceAuthorization,
} from "@tutti/shared/schemas/internal";
import { ExternalReferenceCache } from "../../reference-access/cache.js";
import {
  ExternalReferenceAccess,
  type ReferenceInvocation,
  ReferenceAuthorizationRequiredError,
} from "../../reference-access/service.js";
import {
  recordExternalReferenceRead,
  recordExternalReferenceAccessRequirement,
} from "../../reference-access/read-evidence.js";
import type { HostProjectStore } from "../../store/index.js";
import {
  downloadStagedUploadWithResolver,
  cleanupDownloadedStagedUpload,
  type StagedUploadResolver,
} from "../http/routes/project-api/staged-uploads.js";
import type { HostLocalLaunchStatus } from "../http/routes/local-control.js";
import type { LaunchPreparationResult } from "./launch.js";
import { readHostRegistrationSecret } from "./machine-local.js";

export function createExternalReferenceRuntime(options: {
  preparation: LaunchPreparationResult;
  store: HostProjectStore;
  resolveStagedUpload: StagedUploadResolver;
  getLaunchStatus: () => HostLocalLaunchStatus;
}) {
  const { preparation } = options;
  async function request(
    action: "list" | "read" | "resolve" | "authorization_status",
    invocation: ReferenceInvocation,
    sourceRef?: string,
    documentUrl?: string,
    authorizationRef?: string,
  ) {
    const relay = options.getLaunchStatus().relay;
    if (!relay) throw new Error("reference_host_offline");
    const secret = readHostRegistrationSecret(preparation.tutti_home, preparation.project_id);
    const requestRef = `eref_${randomUUID().replaceAll("-", "")}`;
    const result = await requestExternalReferences({
      relayUrl: preparation.relay_url,
      ...(invocation.signal ? { signal: invocation.signal } : {}),
      body: {
        supports_drive_files: true,
        project_identity: { source: "git_config", project_id: preparation.project_id },
        host_auth: { kind: "host_registration_secret_v1", secret: secret.secret },
        relay_project_ref: relay.relay_project_ref,
        host_connection_ref: relay.host_connection_ref,
        request_ref: requestRef,
        invocation_ref: invocation.reference_invocation_ref,
        action,
        ...(sourceRef === undefined ? {} : { source_ref: sourceRef }),
        ...(documentUrl === undefined ? {} : { document_url: documentUrl }),
        ...(authorizationRef === undefined ? {} : { authorization_ref: authorizationRef }),
      },
    });
    if (isReferenceAuthorizationRequired(result)) {
      recordExternalReferenceAccessRequirement(
        options.store.db,
        invocation,
        requestRef,
        result.authorization,
      );
      throw new ReferenceAuthorizationRequiredError(result);
    }
    return result;
  }
  return new ExternalReferenceAccess({
    authorizationStatus: async (ref, invocation) => {
      const result = await request("authorization_status", invocation, undefined, undefined, ref);
      if (!isReferenceAuthorization(result)) throw new Error("reference_authorization_invalid");
      return result;
    },
    createCache: () =>
      new ExternalReferenceCache({
        workspaceRoot: preparation.workspace_root,
        ledgerRoot: join(
          preparation.tutti_home,
          "projects",
          preparation.project_id,
          "reference-cache",
        ),
      }),
    list: async (invocation) => {
      const result = await request("list", invocation);
      if (!isExternalReferenceList(result)) throw new Error("reference_list_invalid");
      return result.items;
    },
    resolve: async (url, invocation) => {
      const result = await request("resolve", invocation, undefined, url);
      if (!isExternalReferenceDescriptor(result)) throw new Error("reference_resolve_invalid");
      return result;
    },
    read: async (sourceRef, invocation) => {
      const result = await request("read", invocation, sourceRef);
      if (!isExternalReferenceReadResult(result) || result.source.source_ref !== sourceRef)
        throw new Error("reference_read_invalid");
      if (result.size_bytes === 0)
        return {
          content: Buffer.alloc(0),
          revision: result.revision,
          media_type: result.media_type,
        };
      if (!result.upload_id) throw new Error("reference_read_invalid");
      const downloaded = await downloadStagedUploadWithResolver({
        resolveStagedUpload: options.resolveStagedUpload,
        purpose: "reference_file",
        expected: {
          upload_id: result.upload_id,
          file_name: `${sourceRef}.bin`,
          size_bytes: result.size_bytes,
          sha256: `sha256:${result.sha256}`,
          media_type: result.media_type,
        },
      });
      await cleanupDownloadedStagedUpload(downloaded);
      return {
        content: downloaded.content,
        revision: result.revision,
        media_type: result.media_type,
      };
    },
    recordRead: (invocation, copy) =>
      recordExternalReferenceRead(options.store.db, invocation, copy),
  });
}
