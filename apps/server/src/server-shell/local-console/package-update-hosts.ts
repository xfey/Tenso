import type { ProjectId } from "@tutti/shared/ids";

import {
  inspectMachineProject,
  type MachineProjectInspection,
} from "../cli/machine-project-inspector.js";
import {
  readHostLocalPackageUpdateReadiness,
  requestHostLocalIdleShutdown,
} from "../cli/local-control-client.js";
import { createRuntimeEndpointProbe, waitForHostShutdown } from "../cli/host-runtime-endpoint.js";
import { spawnDetachedHost, waitForManagedHostReady } from "../cli/managed-host.js";
import { resolveManagedProjectContext } from "../cli/project-resolver.js";
import { hasProjectModelConfiguration } from "../managed-access/project-provider.js";

const PACKAGE_UPDATE_HOST_SHUTDOWN_WAIT_MS = 15_000;

export type PackageUpdateHostStopResult = "stopped" | "host_busy" | "host_identity_unverified";

export async function stopPackageUpdateHost(options: {
  tuttiHome: string;
  projectId: ProjectId;
  fetchImpl?: typeof fetch;
}): Promise<PackageUpdateHostStopResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let inspection: MachineProjectInspection;
  try {
    inspection = await inspectMachineProject(options.projectId, {
      tuttiHome: options.tuttiHome,
      fetchImpl,
    });
  } catch {
    return "host_identity_unverified";
  }
  if (
    inspection.host.kind !== "running" ||
    !inspection.host.identity_verified ||
    inspection.endpoint.kind !== "valid"
  ) {
    return "host_identity_unverified";
  }
  const endpoint = inspection.endpoint.record;
  try {
    const readiness = await readHostLocalPackageUpdateReadiness({ endpoint, fetchImpl });
    if (readiness === "busy") {
      return "host_busy";
    }
    if (readiness === "unsupported") {
      return "host_identity_unverified";
    }
    const disposition = await requestHostLocalIdleShutdown({ endpoint, fetchImpl });
    if (disposition === "busy") {
      return "host_busy";
    }
    if (disposition !== "accepted") {
      return "host_identity_unverified";
    }
    await waitForHostShutdown({
      endpoint,
      probeRuntimeEndpoint: createRuntimeEndpointProbe(fetchImpl),
      shutdownWaitMs: PACKAGE_UPDATE_HOST_SHUTDOWN_WAIT_MS,
    });
    return "stopped";
  } catch {
    return "host_identity_unverified";
  }
}

export async function restorePackageUpdateHosts(options: {
  tuttiHome: string;
  projectIds: readonly ProjectId[];
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<{ restored_project_ids: ProjectId[]; failed_project_ids: ProjectId[] }> {
  const restored: ProjectId[] = [];
  const failed: ProjectId[] = [];
  for (const projectId of [...new Set(options.projectIds)].sort()) {
    try {
      const inspection = await inspectMachineProject(projectId, {
        tuttiHome: options.tuttiHome,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      if (inspection.host.kind === "running" && inspection.host.identity_verified) {
        restored.push(projectId);
        continue;
      }
      const project = resolveManagedProjectContext({
        target: projectId,
        env: { ...options.env, TUTTI_HOME: options.tuttiHome },
      });
      if (!project.workspace_exists || !hasProjectModelConfiguration(project.provider_config)) {
        failed.push(projectId);
        continue;
      }
      const startup = spawnDetachedHost({
        tuttiHome: options.tuttiHome,
        projectId,
        workspaceRoot: project.workspace_root,
        env: {
          ...options.env,
          TUTTI_HOME: options.tuttiHome,
          // The detached Console omits invocation-specific Relay settings.
          // Restore each project's saved origin instead of silently rebinding it.
          ...(project.binding?.relay_url === undefined
            ? {}
            : { TUTTI_RELAY_URL: project.binding.relay_url }),
        },
        inheritProcessEnv: false,
      });
      await waitForManagedHostReady({
        tuttiHome: options.tuttiHome,
        projectId,
        workspaceRoot: project.workspace_root,
        inviteMode: "preserve",
        startupAttemptRef: startup.startup_attempt_ref,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      restored.push(projectId);
    } catch {
      failed.push(projectId);
    }
  }
  return { restored_project_ids: restored, failed_project_ids: failed };
}
