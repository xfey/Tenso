import type {
  CollaborationLifecycleCommand,
  CollaborationLifecycleResponse,
} from "@tutti/shared/schemas/internal";
import { withHostStoreTransaction, type HostProjectStore } from "../store/index.js";

type State = {
  binding_ref: string;
  lifecycle_version: number;
  connection_state: "active" | "disabled";
  tasks_paused: number;
};
export class CollaborationPausedError extends Error {
  readonly statusCode = 409;
  readonly code = "collaboration_paused";
  readonly reasonCode = "collaboration_paused";
  constructor() {
    super("collaboration_paused");
  }
}
/** Relay sync is the only input. Platform disconnect is terminal in the MVP. */
export class HostCollaborationLifecycle {
  private synchronized = false;
  constructor(
    private readonly store: HostProjectStore,
    private readonly enabled: boolean,
    private readonly now: () => Date,
  ) {}
  private read(): State | undefined {
    return this.store.db
      .prepare<[], State>("SELECT * FROM collaboration_lifecycle WHERE singleton=1")
      .get();
  }
  canStartWork(): boolean {
    if (!this.enabled) return true;
    const row = this.read();
    return this.synchronized && row?.connection_state === "active" && row.tasks_paused === 0;
  }
  assertGeneration(binding: string, version: number): void {
    if (!this.enabled) return;
    const row = this.read();
    if (!row || row.binding_ref !== binding || row.lifecycle_version !== version)
      throw new CollaborationPausedError();
  }
  assertCanStartWork(): void {
    if (!this.canStartWork()) throw new CollaborationPausedError();
  }
  handle(command: CollaborationLifecycleCommand): CollaborationLifecycleResponse {
    const snapshot = (
      kind: CollaborationLifecycleResponse["kind"],
    ): CollaborationLifecycleResponse => {
      const row = this.read();
      return {
        kind,
        lifecycle_version: row?.lifecycle_version ?? 0,
        connection_state: row?.connection_state ?? "disabled",
        tasks_paused: row?.tasks_paused !== 0,
      };
    };
    if (!this.enabled) return snapshot("unsupported");
    return withHostStoreTransaction(this.store.db, (tx) => {
      const row = this.read();
      if (
        command.action !== "sync" ||
        Date.parse(command.valid_until) <= this.now().getTime() ||
        (row &&
          (row.binding_ref !== command.binding_ref ||
            row.lifecycle_version > command.lifecycle_version ||
            (row.connection_state === "disabled" && command.connection_state === "active")))
      )
        return snapshot("stale");
      tx.prepare(
        `INSERT INTO collaboration_lifecycle VALUES (1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET
        lifecycle_version=excluded.lifecycle_version,connection_state=excluded.connection_state,tasks_paused=excluded.tasks_paused,changed_at=excluded.changed_at`,
      ).run(
        command.binding_ref,
        command.lifecycle_version,
        command.connection_state,
        Number(command.connection_state === "disabled"),
        this.now().toISOString(),
      );
      this.synchronized = true;
      return snapshot("applied");
    });
  }
}
