import { describe, expect, it } from "vitest";
import { scoreThemes } from "@tutti/ui";

import { selectExecutionScoreTheme } from "./execution-score-theme.js";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

function observableMemoryStorage(): {
  storage: Pick<Storage, "getItem" | "setItem">;
  value: () => string | null;
} {
  let storedValue: string | null = null;
  return {
    storage: {
      getItem: () => storedValue,
      setItem: (_key, value) => {
        storedValue = value;
      },
    },
    value: () => storedValue,
  };
}

describe("execution score theme selection", () => {
  it("keeps one execution stable and exhausts a shuffled bag before repeating", () => {
    const storage = memoryStorage();
    const first = selectExecutionScoreTheme("run-1", { storage, random: () => 0.4 });
    const refreshed = selectExecutionScoreTheme("run-1", { storage, random: () => 0.9 });
    const sequence = Array.from({ length: scoreThemes.length - 1 }, (_, index) =>
      selectExecutionScoreTheme(`run-${index + 2}`, { storage, random: () => 0.4 }),
    );

    expect(refreshed.id).toBe(first.id);
    expect(new Set([first.id, ...sequence.map((theme) => theme.id)]).size).toBe(scoreThemes.length);
  });

  it("does not repeat the previous theme at a new bag boundary", () => {
    const storage = memoryStorage();
    const sequence = Array.from({ length: scoreThemes.length + 1 }, (_, index) =>
      selectExecutionScoreTheme(`activity-${index}`, { storage, random: () => 0 }),
    );

    expect(sequence.at(-1)?.id).not.toBe(sequence.at(-2)?.id);
  });

  it("starts an independent bag when an available storage has no saved state", () => {
    const firstStorage = observableMemoryStorage();
    const secondStorage = observableMemoryStorage();

    selectExecutionScoreTheme("run-from-first-session", {
      storage: firstStorage.storage,
      random: () => 0.4,
    });
    selectExecutionScoreTheme("run-from-second-session", {
      storage: secondStorage.storage,
      random: () => 0.4,
    });

    const firstState = JSON.parse(firstStorage.value() ?? "null") as {
      assignments: Array<{ identity: string }>;
    };
    const secondState = JSON.parse(secondStorage.value() ?? "null") as {
      assignments: Array<{ identity: string }>;
    };
    expect(firstState.assignments.map((assignment) => assignment.identity)).toEqual([
      "run-from-first-session",
    ]);
    expect(secondState.assignments.map((assignment) => assignment.identity)).toEqual([
      "run-from-second-session",
    ]);
  });
});
