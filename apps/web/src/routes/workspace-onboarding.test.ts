import { createRelayAccountRef, createRelayProjectRef } from "@tutti/shared/ids";
import { describe, expect, it, vi } from "vitest";

import {
  consumeInitialChatOnboarding,
  consumeProductTourOnboarding,
  markWorkspaceOnboardingPending,
  readWorkspaceOnboarding,
} from "./workspace-onboarding.js";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    values,
  };
}

describe("Workspace onboarding session", () => {
  it("marks both first-use hints for one account and project", () => {
    const storage = memoryStorage();
    const accountRef = createRelayAccountRef();
    const relayProjectRef = createRelayProjectRef();

    markWorkspaceOnboardingPending(accountRef, relayProjectRef, { storage });

    expect(readWorkspaceOnboarding(accountRef, relayProjectRef, { storage })).toEqual({
      version: 1,
      start_chat_pending: true,
      tour_pending: true,
    });
  });

  it("consumes the Chat and tour hints independently and removes an empty record", () => {
    const storage = memoryStorage();
    const accountRef = createRelayAccountRef();
    const relayProjectRef = createRelayProjectRef();
    markWorkspaceOnboardingPending(accountRef, relayProjectRef, { storage });

    consumeInitialChatOnboarding(accountRef, relayProjectRef, { storage });
    expect(readWorkspaceOnboarding(accountRef, relayProjectRef, { storage })).toEqual({
      version: 1,
      start_chat_pending: false,
      tour_pending: true,
    });

    consumeProductTourOnboarding(accountRef, relayProjectRef, { storage });
    expect(readWorkspaceOnboarding(accountRef, relayProjectRef, { storage })).toEqual({
      version: 1,
      start_chat_pending: false,
      tour_pending: false,
    });
    expect(storage.values.size).toBe(0);
  });

  it("keeps account and project records isolated", () => {
    const storage = memoryStorage();
    const firstAccount = createRelayAccountRef();
    const secondAccount = createRelayAccountRef();
    const firstProject = createRelayProjectRef();
    const secondProject = createRelayProjectRef();
    markWorkspaceOnboardingPending(firstAccount, firstProject, { storage });

    expect(readWorkspaceOnboarding(secondAccount, firstProject, { storage }).tour_pending).toBe(
      false,
    );
    expect(readWorkspaceOnboarding(firstAccount, secondProject, { storage }).tour_pending).toBe(
      false,
    );
    expect(readWorkspaceOnboarding(firstAccount, firstProject, { storage }).tour_pending).toBe(
      true,
    );
  });

  it.each([
    "not-json",
    JSON.stringify({ version: 2, start_chat_pending: true, tour_pending: true }),
    JSON.stringify({ version: 1, start_chat_pending: "yes", tour_pending: true }),
  ])("treats malformed or unsupported state as empty", (serialized) => {
    const accountRef = createRelayAccountRef();
    const relayProjectRef = createRelayProjectRef();
    const storage = {
      getItem: () => serialized,
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };

    expect(readWorkspaceOnboarding(accountRef, relayProjectRef, { storage })).toEqual({
      version: 1,
      start_chat_pending: false,
      tour_pending: false,
    });
  });

  it("fails open when browser storage throws", () => {
    const accountRef = createRelayAccountRef();
    const relayProjectRef = createRelayProjectRef();
    const storage = {
      getItem: () => {
        throw new Error("storage unavailable");
      },
      setItem: () => {
        throw new Error("storage unavailable");
      },
      removeItem: () => {
        throw new Error("storage unavailable");
      },
    };

    expect(() =>
      markWorkspaceOnboardingPending(accountRef, relayProjectRef, { storage }),
    ).not.toThrow();
    expect(() =>
      consumeInitialChatOnboarding(accountRef, relayProjectRef, { storage }),
    ).not.toThrow();
    expect(readWorkspaceOnboarding(accountRef, relayProjectRef, { storage })).toEqual({
      version: 1,
      start_chat_pending: false,
      tour_pending: false,
    });
  });
});
