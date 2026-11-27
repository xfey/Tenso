export class LocalConsoleOperationConflictError extends Error {
  readonly statusCode = 409;
  readonly code = "package_update_in_progress";

  constructor() {
    super("Tenso is restarting to install an update.");
    this.name = "LocalConsoleOperationConflictError";
  }
}

export type LocalConsolePackageUpdateOperationLease = {
  release: () => void;
};

export type LocalConsoleOperationState = "idle" | "project_busy" | "package_update";

export class LocalConsoleOperationCoordinator {
  #operationTail: Promise<void> = Promise.resolve();
  #projectTails = new Map<string, Promise<void>>();
  #pendingOperations = 0;
  #backgroundRestore = false;
  #skippedRestores = new Set<string>();
  #backgroundProjects = new Map<string, Promise<unknown>>();
  #packageUpdateOwner: symbol | undefined;

  isRestoringProjects(): boolean {
    return this.#backgroundRestore;
  }

  state(): LocalConsoleOperationState {
    if (this.#packageUpdateOwner !== undefined) {
      return "package_update";
    }
    return this.#pendingOperations > 0 || this.#backgroundRestore ? "project_busy" : "idle";
  }

  runProjectOperation<T>(operation: () => T | Promise<T>, projectId?: string): Promise<T> {
    if (this.#packageUpdateOwner !== undefined) {
      return Promise.reject(new LocalConsoleOperationConflictError());
    }
    this.#pendingOperations += 1;
    // Snapshot dependencies now: a later background restore must not create a
    // cycle with this queued foreground operation.
    const pendingRestore =
      projectId === undefined
        ? [...this.#backgroundProjects.values()]
        : [this.#backgroundProjects.get(projectId)].filter((item) => item !== undefined);
    const dependencies = [
      this.#operationTail,
      ...pendingRestore,
      ...(projectId === undefined
        ? [...this.#projectTails.values()]
        : [this.#projectTails.get(projectId)]),
    ].filter((dependency) => dependency !== undefined);
    const result = Promise.allSettled(dependencies).then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    if (projectId === undefined) this.#operationTail = tail;
    else this.#projectTails.set(projectId, tail);
    return result.finally(() => {
      if (projectId !== undefined && this.#projectTails.get(projectId) === tail)
        this.#projectTails.delete(projectId);
      this.#pendingOperations = Math.max(0, this.#pendingOperations - 1);
    });
  }

  runBackgroundProjectOperation<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    if (!this.#backgroundRestore || this.#backgroundProjects.has(projectId))
      return Promise.reject(new LocalConsoleOperationConflictError());
    // Background projects share the mutation boundary for their own project.
    // Unrelated foreground work can continue while their network connection waits.
    const result = Promise.allSettled([
      this.#operationTail,
      ...(this.#projectTails.has(projectId) ? [this.#projectTails.get(projectId)!] : []),
    ]).then(operation);
    this.#backgroundProjects.set(projectId, result);
    return result.finally(() => {
      this.#backgroundProjects.delete(projectId);
    });
  }

  skipBackgroundRestore(projectId: string): void {
    if (this.#backgroundRestore) this.#skippedRestores.add(projectId);
  }

  shouldSkipBackgroundRestore(projectId: string): boolean {
    return this.#skippedRestores.has(projectId);
  }

  tryBeginBackgroundRestore(): LocalConsolePackageUpdateOperationLease | null {
    if (this.state() !== "idle") return null;
    this.#backgroundRestore = true;
    this.#skippedRestores.clear();
    return {
      release: () => {
        this.#backgroundRestore = false;
      },
    };
  }

  tryBeginPackageUpdate(): LocalConsolePackageUpdateOperationLease | null {
    if (
      this.#packageUpdateOwner !== undefined ||
      this.#pendingOperations > 0 ||
      this.#backgroundRestore
    ) {
      return null;
    }
    const owner = Symbol("localConsolePackageUpdate");
    this.#packageUpdateOwner = owner;
    let released = false;
    return {
      release: () => {
        if (released) {
          return;
        }
        released = true;
        if (this.#packageUpdateOwner === owner) {
          this.#packageUpdateOwner = undefined;
        }
      },
    };
  }
}
