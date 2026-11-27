import { scoreThemes, type ScoreTheme, type ScoreThemeId } from "@tutti/ui";

type ScoreThemeSessionState = {
  assignments: Array<{ identity: string; themeId: ScoreThemeId }>;
  bag: ScoreThemeId[];
  recent?: ScoreThemeId;
};

type ThemeStorage = Pick<Storage, "getItem" | "setItem">;

type SelectExecutionScoreThemeOptions = {
  storage?: ThemeStorage | null;
  random?: () => number;
  themes?: readonly ScoreTheme[];
};

const STORAGE_KEY = "tutti.execution-score-themes.v1";
const MAX_ASSIGNMENTS = 40;
let fallbackState: ScoreThemeSessionState = { assignments: [], bag: [] };

function emptyState(): ScoreThemeSessionState {
  return { assignments: [], bag: [] };
}

function browserSessionStorage(): ThemeStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function validState(value: unknown, themeIds: ReadonlySet<string>): ScoreThemeSessionState | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<ScoreThemeSessionState>;
  if (!Array.isArray(candidate.assignments) || !Array.isArray(candidate.bag)) return null;

  const assignments = candidate.assignments.filter(
    (assignment): assignment is { identity: string; themeId: ScoreThemeId } =>
      typeof assignment === "object" &&
      assignment !== null &&
      typeof (assignment as { identity?: unknown }).identity === "string" &&
      themeIds.has(String((assignment as { themeId?: unknown }).themeId)),
  );
  const bag = candidate.bag.filter(
    (themeId): themeId is ScoreThemeId => typeof themeId === "string" && themeIds.has(themeId),
  );
  const recent =
    typeof candidate.recent === "string" && themeIds.has(candidate.recent)
      ? candidate.recent
      : undefined;
  return { assignments, bag, ...(recent === undefined ? {} : { recent }) };
}

function readState(
  storage: ThemeStorage | null,
  themeIds: ReadonlySet<string>,
): ScoreThemeSessionState {
  if (storage === null) return fallbackState;
  try {
    const serialized = storage.getItem(STORAGE_KEY);
    if (serialized === null) return emptyState();
    return validState(JSON.parse(serialized), themeIds) ?? emptyState();
  } catch {
    return fallbackState;
  }
}

function writeState(storage: ThemeStorage | null, state: ScoreThemeSessionState): void {
  fallbackState = state;
  if (storage === null) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // A memory fallback still keeps adjacent mounts stable when storage is unavailable.
  }
}

function shuffledThemeIds(
  themes: readonly ScoreTheme[],
  recent: ScoreThemeId | undefined,
  random: () => number,
): ScoreThemeId[] {
  const ids = themes.map((theme) => theme.id);
  for (let index = ids.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.min(index, Math.max(0, Math.floor(random() * (index + 1))));
    [ids[index], ids[swapIndex]] = [ids[swapIndex] as ScoreThemeId, ids[index] as ScoreThemeId];
  }
  if (ids.length > 1 && ids[0] === recent) {
    const replacement = ids.findIndex((themeId) => themeId !== recent);
    [ids[0], ids[replacement]] = [ids[replacement] as ScoreThemeId, ids[0] as ScoreThemeId];
  }
  return ids;
}

export function selectExecutionScoreTheme(
  identity: string,
  options: SelectExecutionScoreThemeOptions = {},
): ScoreTheme {
  const themes = options.themes ?? scoreThemes;
  if (themes.length === 0) throw new Error("Execution score themes are unavailable");
  const themeById = new Map(themes.map((theme) => [theme.id, theme]));
  const themeIds = new Set(themeById.keys());
  const storage = options.storage === undefined ? browserSessionStorage() : options.storage;
  const state = readState(storage, themeIds);
  const assignment = state.assignments.find((candidate) => candidate.identity === identity);
  const assignedTheme = assignment === undefined ? undefined : themeById.get(assignment.themeId);
  if (assignedTheme !== undefined) return assignedTheme;

  const random = options.random ?? Math.random;
  const bag =
    state.bag.length > 0 ? [...state.bag] : shuffledThemeIds(themes, state.recent, random);
  const themeId = bag.shift();
  const theme = themeId === undefined ? undefined : themeById.get(themeId);
  if (theme === undefined) throw new Error("Execution score themes are unavailable");

  const nextState: ScoreThemeSessionState = {
    assignments: [...state.assignments, { identity, themeId: theme.id }].slice(-MAX_ASSIGNMENTS),
    bag,
    recent: theme.id,
  };
  writeState(storage, nextState);
  return theme;
}
