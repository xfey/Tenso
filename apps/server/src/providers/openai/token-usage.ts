import type { CodexAppServerJsonRpcNotification } from "./app-server/json-rpc.js";

export type OpenAiTokenUsage = {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readInteger(record: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
      return value;
    }
  }

  return undefined;
}

function readNestedInteger(
  record: Record<string, unknown>,
  parentKey: string,
  ...keys: string[]
): number | undefined {
  const nested = record[parentKey];
  return isRecord(nested) ? readInteger(nested, ...keys) : undefined;
}

function fromPartialUsage(input: {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  totalTokens?: number;
}): OpenAiTokenUsage | undefined {
  const inputTokens = input.inputTokens ?? 0;
  const cachedInputTokens = input.cachedInputTokens ?? 0;
  const outputTokens = input.outputTokens ?? 0;
  const reasoningOutputTokens = input.reasoningOutputTokens ?? 0;
  const totalTokens = input.totalTokens ?? inputTokens + outputTokens;

  if (totalTokens <= 0) {
    return undefined;
  }

  return {
    input_tokens: inputTokens,
    cached_input_tokens: cachedInputTokens,
    output_tokens: outputTokens,
    reasoning_output_tokens: reasoningOutputTokens,
    total_tokens: totalTokens,
  };
}

export function extractOpenAiResponseTokenUsage(response: unknown): OpenAiTokenUsage | undefined {
  if (!isRecord(response) || !isRecord(response.usage)) {
    return undefined;
  }

  const inputTokens = readInteger(response.usage, "input_tokens", "inputTokens");
  const cachedInputTokens =
    readNestedInteger(response.usage, "input_tokens_details", "cached_tokens", "cachedTokens") ??
    readNestedInteger(response.usage, "inputTokensDetails", "cached_tokens", "cachedTokens");
  const outputTokens = readInteger(response.usage, "output_tokens", "outputTokens");
  const reasoningOutputTokens =
    readNestedInteger(
      response.usage,
      "output_tokens_details",
      "reasoning_tokens",
      "reasoningTokens",
    ) ??
    readNestedInteger(response.usage, "outputTokensDetails", "reasoning_tokens", "reasoningTokens");
  const totalTokens = readInteger(response.usage, "total_tokens", "totalTokens");

  return fromPartialUsage({
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  });
}

function tokenUsageFromCodexParams(params: unknown): OpenAiTokenUsage | undefined {
  if (!isRecord(params) || !isRecord(params.tokenUsage)) {
    return undefined;
  }

  const total = isRecord(params.tokenUsage.total)
    ? params.tokenUsage.total
    : isRecord(params.tokenUsage.last)
      ? params.tokenUsage.last
      : undefined;
  if (total === undefined) {
    return undefined;
  }

  const inputTokens = readInteger(total, "inputTokens", "input_tokens");
  const cachedInputTokens = readInteger(total, "cachedInputTokens", "cached_input_tokens");
  const outputTokens = readInteger(total, "outputTokens", "output_tokens");
  const reasoningOutputTokens = readInteger(
    total,
    "reasoningOutputTokens",
    "reasoning_output_tokens",
  );
  const totalTokens = readInteger(total, "totalTokens", "total_tokens");

  return fromPartialUsage({
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(reasoningOutputTokens === undefined ? {} : { reasoningOutputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  });
}

export function extractCodexAppServerTokenUsage(
  notifications: readonly CodexAppServerJsonRpcNotification[],
): OpenAiTokenUsage | undefined {
  for (const notification of notifications.toReversed()) {
    if (notification.method !== "thread/tokenUsage/updated") {
      continue;
    }

    const usage = tokenUsageFromCodexParams(notification.params);
    if (usage !== undefined) {
      return usage;
    }
  }

  return undefined;
}

const usageFields = [
  ["input_tokens", "inputTokens"],
  ["cached_input_tokens", "cachedInputTokens"],
  ["output_tokens", "outputTokens"],
  ["reasoning_output_tokens", "reasoningOutputTokens"],
  ["total_tokens", "totalTokens"],
] as const;

function strictCodexUsage(value: unknown): OpenAiTokenUsage | undefined {
  if (!isRecord(value)) return undefined;
  const result = {} as OpenAiTokenUsage;
  for (const [key, wire] of usageFields) {
    const number = value[wire];
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0) return undefined;
    result[key] = number;
  }
  if (
    result.cached_input_tokens > result.input_tokens ||
    result.reasoning_output_tokens > result.output_tokens ||
    result.total_tokens !== result.input_tokens + result.output_tokens
  )
    return undefined;
  return result;
}

/**
 * Pinned app-server emits a cumulative Thread total and the last model request.
 * The first notification in each owned turn establishes its pre-request baseline;
 * subsequent cumulative deltas include every tool round without replaying earlier
 * turns. Missing, reset or inconsistent counters remain unknown, never zero usage.
 */
export function extractCodexInvocationTokenUsage(
  notifications: readonly CodexAppServerJsonRpcNotification[],
  threadId: string,
  turnIds: readonly string[],
): OpenAiTokenUsage | undefined {
  if (!turnIds.length || new Set(turnIds).size !== turnIds.length) return undefined;
  const sum: OpenAiTokenUsage = {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
  for (const turnId of turnIds) {
    let previous: OpenAiTokenUsage | undefined;
    let observed = false;
    for (const notification of notifications) {
      const p = notification.params;
      if (
        notification.method !== "thread/tokenUsage/updated" ||
        !isRecord(p) ||
        p.threadId !== threadId ||
        p.turnId !== turnId
      )
        continue;
      if (!isRecord(p.tokenUsage)) return undefined;
      const total = strictCodexUsage(p.tokenUsage.total);
      const last = strictCodexUsage(p.tokenUsage.last);
      if (!total || !last) return undefined;
      const deltaUsage = {} as OpenAiTokenUsage;
      for (const [key] of usageFields) {
        if (total[key] < last[key]) return undefined;
        const delta = previous ? total[key] - previous[key] : last[key];
        if (delta < 0 || !Number.isSafeInteger(sum[key] + delta)) return undefined;
        deltaUsage[key] = delta;
      }
      if (
        deltaUsage.cached_input_tokens > deltaUsage.input_tokens ||
        deltaUsage.reasoning_output_tokens > deltaUsage.output_tokens
      )
        return undefined;
      for (const [key] of usageFields) sum[key] += deltaUsage[key];
      previous = total;
      observed = true;
    }
    if (!observed) return undefined;
  }
  return sum.total_tokens > 0 ? sum : undefined;
}
