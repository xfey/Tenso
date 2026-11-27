import type { RelayAccountRef, RelayProjectRef } from "@tutti/shared/ids";

export type WorkspaceOnboardingSessionRecord = {
  version: 1;
  start_chat_pending: boolean;
  tour_pending: boolean;
};

type OnboardingStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type WorkspaceOnboardingStorageOptions = {
  storage?: OnboardingStorage | null;
};

const STORAGE_PREFIX = "tutti.workspace-onboarding.v1";
const EMPTY_RECORD: WorkspaceOnboardingSessionRecord = {
  version: 1,
  start_chat_pending: false,
  tour_pending: false,
};

function browserSessionStorage(): OnboardingStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function resolveStorage(options: WorkspaceOnboardingStorageOptions): OnboardingStorage | null {
  return options.storage === undefined ? browserSessionStorage() : options.storage;
}

function storageKey(accountRef: RelayAccountRef, relayProjectRef: RelayProjectRef): string {
  return `${STORAGE_PREFIX}:${accountRef}:${relayProjectRef}`;
}

function validRecord(value: unknown): WorkspaceOnboardingSessionRecord | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const candidate = value as Partial<WorkspaceOnboardingSessionRecord>;
  return candidate.version === 1 &&
    typeof candidate.start_chat_pending === "boolean" &&
    typeof candidate.tour_pending === "boolean"
    ? {
        version: 1,
        start_chat_pending: candidate.start_chat_pending,
        tour_pending: candidate.tour_pending,
      }
    : null;
}

function writeRecord(
  storage: OnboardingStorage | null,
  key: string,
  record: WorkspaceOnboardingSessionRecord,
): void {
  if (storage === null) {
    return;
  }

  try {
    if (!record.start_chat_pending && !record.tour_pending) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(record));
  } catch {
    // First-use hints are best-effort and must never block join or Workspace entry.
  }
}

export function readWorkspaceOnboarding(
  accountRef: RelayAccountRef,
  relayProjectRef: RelayProjectRef,
  options: WorkspaceOnboardingStorageOptions = {},
): WorkspaceOnboardingSessionRecord {
  const storage = resolveStorage(options);
  if (storage === null) {
    return { ...EMPTY_RECORD };
  }

  try {
    const serialized = storage.getItem(storageKey(accountRef, relayProjectRef));
    return serialized === null
      ? { ...EMPTY_RECORD }
      : (validRecord(JSON.parse(serialized)) ?? { ...EMPTY_RECORD });
  } catch {
    return { ...EMPTY_RECORD };
  }
}

export function markWorkspaceOnboardingPending(
  accountRef: RelayAccountRef,
  relayProjectRef: RelayProjectRef,
  options: WorkspaceOnboardingStorageOptions = {},
): void {
  const storage = resolveStorage(options);
  writeRecord(storage, storageKey(accountRef, relayProjectRef), {
    version: 1,
    start_chat_pending: true,
    tour_pending: true,
  });
}

function consumeWorkspaceOnboardingFlag(
  accountRef: RelayAccountRef,
  relayProjectRef: RelayProjectRef,
  flag: "start_chat_pending" | "tour_pending",
  options: WorkspaceOnboardingStorageOptions,
): void {
  const storage = resolveStorage(options);
  const current = readWorkspaceOnboarding(accountRef, relayProjectRef, { storage });
  if (!current[flag]) {
    return;
  }

  writeRecord(storage, storageKey(accountRef, relayProjectRef), {
    ...current,
    [flag]: false,
  });
}

export function consumeInitialChatOnboarding(
  accountRef: RelayAccountRef,
  relayProjectRef: RelayProjectRef,
  options: WorkspaceOnboardingStorageOptions = {},
): void {
  consumeWorkspaceOnboardingFlag(accountRef, relayProjectRef, "start_chat_pending", options);
}

export function consumeProductTourOnboarding(
  accountRef: RelayAccountRef,
  relayProjectRef: RelayProjectRef,
  options: WorkspaceOnboardingStorageOptions = {},
): void {
  consumeWorkspaceOnboardingFlag(accountRef, relayProjectRef, "tour_pending", options);
}
