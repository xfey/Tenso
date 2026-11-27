import { Value } from "@sinclair/typebox/value";
import { prepareNativeConsoleAuthority, readNativeConsoleAccountUsage } from "@tutti/relay-client";
import { Type, type Static } from "@sinclair/typebox";
import { IdempotencyKeySchema, ProjectIdSchema } from "@tutti/shared/schemas/domain";
import type { ProjectId } from "@tutti/shared/ids";
import { resolveLaunchLocalContext } from "../cli/launch.js";
import { NativeManagedState } from "../managed-access/state.js";
import { findNativeManagedProject } from "../managed-access/state.js";
import { readExistingManagedTarget } from "../managed-access/existing-project.js";
import { ManagedLocalStateError } from "../managed-access/private-store.js";
import {
  reconcileNativePreparation,
  validateNativePreparation,
} from "../managed-access/transport.js";
import type { CreationJournal } from "../managed-access/records.js";
import {
  createLocalConsoleOperationEnvironment,
  type LocalConsoleInvocationContext,
} from "./invocation-context.js";
import type { LocalConsoleOperationCoordinator } from "./operation-coordinator.js";
import type { LocalConsoleProjectService } from "./project-service.js";

export const ManagedDraftInputSchema = Type.Object(
  {
    request_ref: IdempotencyKeySchema,
    workspace_path: Type.String({ minLength: 1, maxLength: 4096 }),
    display_name: Type.String({ minLength: 1, maxLength: 80 }),
    description: Type.Optional(Type.String({ maxLength: 160 })),
    surface: Type.Union([Type.Literal("standalone"), Type.Literal("feishu")]),
    existing_project_id: Type.Optional(ProjectIdSchema),
  },
  { additionalProperties: false },
);
export type ManagedDraftInput = Static<typeof ManagedDraftInputSchema>;

function projection(row: CreationJournal) {
  return {
    request_ref: row.request_ref,
    project_id: row.project_id,
    display_name: row.display_name,
    workspace_path: row.workspace_root,
    ...(row.description === undefined ? {} : { description: row.description }),
    surface: row.surface,
    ...(row.existing_relay_project_ref === undefined
      ? {}
      : { existing_project_id: row.project_id }),
    state: row.state,
    expires_at: row.expires_at,
  };
}

// Native orchestration only. No project SQLite, Git writes, model key or browser account authority.
export class LocalConsoleManagedProjectService {
  constructor(
    private readonly options: {
      tuttiHome: string;
      operations: LocalConsoleOperationCoordinator;
      serviceEnvironment?: NodeJS.ProcessEnv;
      fetchImpl?: typeof fetch;
      now?: () => Date;
      projects?: Pick<LocalConsoleProjectService, "launchAuthorizedProject">;
    },
  ) {}

  private environment(context: LocalConsoleInvocationContext) {
    return createLocalConsoleOperationEnvironment({
      serviceEnvironment: this.options.serviceEnvironment ?? process.env,
      invocationEnvironment: context.environment,
      tuttiHome: this.options.tuttiHome,
    });
  }
  private state(context: LocalConsoleInvocationContext) {
    const env = this.environment(context);
    return new NativeManagedState({
      tuttiHome: this.options.tuttiHome,
      relayUrl: env.TUTTI_RELAY_URL ?? "https://tenso.work",
    });
  }

  prepare(input: ManagedDraftInput, context: LocalConsoleInvocationContext) {
    return this.options.operations.runProjectOperation(() => {
      if (!Value.Check(ManagedDraftInputSchema, input) || !input.display_name.trim())
        throw new ManagedLocalStateError("managed_creation_input_invalid");
      const local = resolveLaunchLocalContext({
        workspacePath: input.workspace_path,
        env: this.environment(context),
        cwd: context.source === "terminal" ? context.currentDirectory : this.options.tuttiHome,
      });
      if (local.existing_identity.kind !== "missing" && input.existing_project_id === undefined)
        throw new ManagedLocalStateError("managed_existing_project_requires_opt_in");
      const state = this.state(context);
      let existing;
      if (input.existing_project_id !== undefined) {
        const target = readExistingManagedTarget({
          tuttiHome: this.options.tuttiHome,
          relayOrigin: state.origin,
          projectId: input.existing_project_id as ProjectId,
          workspaceRoot: local.workspace_root,
          surface: input.surface,
          // Drafting does not change the live provider. Launch stops only after proof.
          requireStopped: false,
        });
        const previous = findNativeManagedProject({
          tuttiHome: this.options.tuttiHome,
          relayUrl: state.origin,
          projectId: input.existing_project_id,
        });
        if (previous !== null && previous.journal.state !== "registered")
          throw new ManagedLocalStateError("managed_reauthorization_conflict");
        const pointer = state.projectPointer(input.existing_project_id);
        existing = {
          ...target,
          ...(pointer ? { previousRequestRef: pointer.request_ref } : {}),
        };
      }
      const row = state.createDraft({
        requestRef: input.request_ref,
        workspaceRoot: local.workspace_root,
        displayName: input.display_name.trim(),
        ...(input.description === undefined ? {} : { description: input.description.trim() }),
        surface: input.surface,
        ...(existing === undefined ? {} : { projectId: input.existing_project_id!, existing }),
        now: this.options.now?.() ?? new Date(),
      });
      return {
        draft: projection(row),
        relay_origin: state.origin,
        preparation: state.preparationBody(row.request_ref),
      };
    }, input.existing_project_id ?? "new-project");
  }

  read(requestRef: string, context: LocalConsoleInvocationContext) {
    const state = this.state(context);
    return {
      draft: projection(state.read(requestRef)),
      relay_origin: state.origin,
      preparation: state.preparationBody(requestRef),
    };
  }

  readAccountUsage(context: LocalConsoleInvocationContext, consoleToken?: string) {
    if (!consoleToken) throw new ManagedLocalStateError("console_setup_access_invalid");
    // Reading credit creates no project, journal, gateway account or credential.
    return readNativeConsoleAccountUsage({
      relayUrl: this.environment(context).TUTTI_RELAY_URL ?? "https://tenso.work",
      consoleToken,
      ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
    });
  }

  async authorize(
    requestRef: string,
    context: LocalConsoleInvocationContext,
    consoleToken?: string,
  ) {
    return this.options.operations.runProjectOperation(async () => {
      if (!consoleToken) throw new ManagedLocalStateError("console_setup_access_invalid");
      const state = this.state(context);
      await prepareNativeConsoleAuthority({
        relayUrl: state.origin,
        body: { console_token: consoleToken, preparation: state.preparationBody(requestRef) },
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      });
      // Never advance the journal from the setup receipt alone: prove the exact native binding.
      await reconcileNativePreparation({
        state,
        requestRef,
        now: this.options.now?.() ?? new Date(),
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      });
      return this.read(requestRef, context);
    }, this.state(context).read(requestRef).project_id);
  }

  async reconcile(requestRef: string, context: LocalConsoleInvocationContext) {
    return this.options.operations.runProjectOperation(async () => {
      const state = this.state(context);
      await reconcileNativePreparation({
        state,
        requestRef,
        now: this.options.now?.() ?? new Date(),
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      });
      return this.read(requestRef, context);
    }, this.state(context).read(requestRef).project_id);
  }

  async validate(requestRef: string, context: LocalConsoleInvocationContext) {
    return this.options.operations.runProjectOperation(async () => {
      const state = this.state(context);
      await reconcileNativePreparation({
        state,
        requestRef,
        now: this.options.now?.() ?? new Date(),
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      });
      const validation = await validateNativePreparation({
        state,
        requestRef,
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      });
      return { ...this.read(requestRef, context), validation };
    }, this.state(context).read(requestRef).project_id);
  }

  async launch(requestRef: string, context: LocalConsoleInvocationContext) {
    return this.options.operations.runProjectOperation(async () => {
      const projects = this.options.projects;
      if (projects === undefined) throw new ManagedLocalStateError("managed_launch_unavailable");
      const state = this.state(context);
      // Re-check current Relay authority immediately before any workspace mutation.
      await reconcileNativePreparation({
        state,
        requestRef,
        now: this.options.now?.() ?? new Date(),
        ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      });
      state.bootstrap(requestRef, this.options.now?.() ?? new Date());
      return projects.launchAuthorizedProject(state, requestRef, context);
    }, this.state(context).read(requestRef).project_id);
  }
}
