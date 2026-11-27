import { emitKeypressEvents } from "node:readline";

import { redactError } from "@tutti/shared/utils";

import {
  configureProjectOpenAiProvider,
  DEFAULT_OPENAI_MODEL,
  discoverOpenAiModels,
  type ConfigureProjectOpenAiProviderResult,
  type OpenAiModelDiscoveryInput,
  type OpenAiModelDiscoveryResult,
} from "../../providers/openai/index.js";
import type { ProjectId } from "@tutti/shared/ids";
import { LaunchError } from "./errors.js";
import { appendHostLogLine, getHostLogFilePath } from "./machine-local.js";
import { renderTuttiTerminalLogo } from "./terminal-logo.js";

type ProviderSetupStep = "base-url" | "api-key" | "model";

type ProviderFormState = {
  step: ProviderSetupStep;
  baseUrl: string;
  apiKey: string;
  modelOptions?: string[];
  modelListStatus?: "loaded" | "unavailable";
  selectedModelIndex?: number;
  customModel?: string;
  error: string | undefined;
};

type ProviderSetupLogEvent = {
  ts: string;
  level: "error";
  scope: "provider_setup";
  event: "provider_validation_failed" | "provider_validation_exception";
  project_id: ProjectId;
  reason?: string;
  retryable?: boolean;
  diagnostic?: unknown;
  error?: unknown;
};

type ProviderKey = {
  name?: string;
  ctrl?: boolean;
};

export type ProviderSetupResult = {
  base_url: string;
  redacted_key: string;
  default_model: string;
  validated_at: string;
};

const HIDE_CURSOR = "\u001B[?25l";
const SHOW_CURSOR = "\u001B[?25h";
const BLINK_ON = "\u001B[5m";
const BLINK_OFF = "\u001B[25m";
const CLEAR = "\u001B[2J\u001B[H";
const FIELD_BOX_WIDTH = 60;
const MODEL_LIST_WINDOW = 8;

function providerSetupCancelled(): LaunchError {
  return new LaunchError(
    "provider_setup_cancelled",
    "Provider setup cancelled.",
    "Run the command again when you are ready.",
  );
}

function renderFieldInput(options: { value: string; secret?: boolean }): string[] {
  const value =
    options.secret && options.value.length > 0 ? "*".repeat(options.value.length) : options.value;
  const visibleValue =
    value.length >= FIELD_BOX_WIDTH ? `<${value.slice(-(FIELD_BOX_WIDTH - 2))}` : value;
  const cursor = `${BLINK_ON}_${BLINK_OFF}`;
  const plainLength = visibleValue.length + 1;
  const padding = Math.max(0, FIELD_BOX_WIDTH - plainLength);

  return [
    `+${"-".repeat(FIELD_BOX_WIDTH + 2)}+`,
    `| ${visibleValue}${cursor}${" ".repeat(padding)} |`,
    `+${"-".repeat(FIELD_BOX_WIDTH + 2)}+`,
  ];
}

function modelOptionsWithCustom(state: ProviderFormState): string[] {
  return [...(state.modelOptions ?? []), ""];
}

function selectedModelIndex(state: ProviderFormState): number {
  const options = modelOptionsWithCustom(state);
  const selected = state.selectedModelIndex ?? 0;
  return Math.min(Math.max(0, selected), Math.max(0, options.length - 1));
}

function selectedModelValue(state: ProviderFormState): string {
  const options = modelOptionsWithCustom(state);
  const selected = selectedModelIndex(state);
  if (selected < (state.modelOptions ?? []).length) {
    return options[selected] ?? "";
  }

  return state.customModel?.trim() ?? "";
}

function renderModelOptions(state: ProviderFormState): string[] {
  const options = modelOptionsWithCustom(state);
  const selected = selectedModelIndex(state);
  const modelCount = state.modelOptions?.length ?? 0;
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(MODEL_LIST_WINDOW / 2), options.length - MODEL_LIST_WINDOW),
  );
  const windowEnd = Math.min(options.length, windowStart + MODEL_LIST_WINDOW);
  const lines: string[] = [];

  if (windowStart > 0) {
    lines.push("  ...");
  }
  for (let index = windowStart; index < windowEnd; index += 1) {
    const marker = index === selected ? ">" : " ";
    const label = index < modelCount ? options[index] : "Custom model";
    const suffix = index < modelCount ? "" : " (type your own)";
    lines.push(`${marker} ${label}${suffix}`);
  }
  if (windowEnd < options.length) {
    lines.push("  ...");
  }

  if (selected === modelCount) {
    lines.push("", ...renderFieldInput({ value: state.customModel ?? "" }));
  }

  return lines;
}

function renderProviderField(state: ProviderFormState): string[] {
  if (state.step === "base-url") {
    return [
      "Step 1/3  Base URL",
      "OpenAI-compatible Responses API base URL; must expose POST /responses.",
      "",
      ...renderFieldInput({
        value: state.baseUrl,
      }),
      "",
      "[Enter] Continue    [Esc] Cancel",
    ];
  }

  if (state.step === "api-key") {
    return [
      "Step 2/3  API Key",
      "Stored only in the machine-local Tenso credential store.",
      "",
      ...renderFieldInput({
        value: state.apiKey,
        secret: true,
      }),
      "",
      "[Enter] Continue    [Esc] Back to Base URL",
    ];
  }

  return [
    "Step 3/3  Model",
    state.modelListStatus === "loaded"
      ? "Choose a model with Up/Down, or move to Custom model and type one."
      : "Could not read the model list. Type a model name in Custom model.",
    "",
    ...renderModelOptions(state),
    "",
    state.error === undefined
      ? "[Enter] Validate    [Esc] Back to API Key"
      : "[Enter] Retry    [Esc] Back to API Key",
  ];
}

export function renderProviderForm(options: {
  state: ProviderFormState;
  footer?: string;
  tty?: boolean;
}): string {
  const lines = [
    CLEAR,
    HIDE_CURSOR,
    renderTuttiTerminalLogo({ tty: options.tty === true }),
    "",
    "Provider setup",
    "Connect a provider compatible with OpenAI's Responses API.",
    "",
    ...renderProviderField(options.state),
    "",
  ];
  if (options.state.error !== undefined) {
    lines.push(`Error: ${options.state.error}`, "");
  }
  if (options.footer !== undefined) {
    lines.push(options.footer);
  }

  return lines.join("\n");
}

export function providerValidationFailureMessage(
  result: ConfigureProjectOpenAiProviderResult,
): string {
  if (result.kind === "configured") {
    return "";
  }

  switch (result.reason) {
    case "provider_auth_invalid":
      return "API key was rejected.";
    case "provider_model_unavailable":
      return "Default model is unavailable for this provider.";
    case "provider_quota_or_billing_required":
      return "Provider quota or billing is not available.";
    case "provider_rate_limited":
      return "Provider is rate limited. Try again later.";
    case "provider_network_error":
      return "Could not reach a Responses API-compatible endpoint.";
    case "provider_request_rejected":
      return "The model service rejected this request. Contact support if this happens again.";
  }
}

function providerValidationExceptionMessage(logged: boolean): string {
  if (logged) {
    return "Could not validate the provider connection. Details were written to the host log.";
  }

  return "Could not validate the provider connection. Host log could not be written.";
}

export function writeProviderSetupValidationLog(options: {
  tuttiHome: string;
  event: Omit<ProviderSetupLogEvent, "ts" | "level" | "scope">;
  now?: () => Date;
}): boolean {
  const logEvent: ProviderSetupLogEvent = {
    ts: (options.now ?? (() => new Date()))().toISOString(),
    level: "error",
    scope: "provider_setup",
    ...options.event,
  };
  const redactedLogEvent = {
    ...logEvent,
    ...(logEvent.error === undefined ? {} : { error: redactError(logEvent.error) }),
  };

  try {
    appendHostLogLine(
      getHostLogFilePath(options.tuttiHome),
      JSON.stringify(redactError(redactedLogEvent)),
    );
    return true;
  } catch {
    return false;
  }
}

async function readProviderForm(options: {
  initialBaseUrl?: string;
  initialApiKey?: string;
  initialStep?: ProviderSetupStep;
  initialError?: string;
  discoverModels?: (input: OpenAiModelDiscoveryInput) => Promise<OpenAiModelDiscoveryResult>;
  stdout: NodeJS.WriteStream;
  stdin: NodeJS.ReadStream;
}): Promise<{ baseUrl: string; apiKey: string; defaultModel: string }> {
  const state: ProviderFormState = {
    step: options.initialStep ?? "base-url",
    baseUrl: options.initialBaseUrl ?? "",
    apiKey: options.initialApiKey ?? "",
    error: options.initialError,
  };

  return await new Promise((resolve, reject) => {
    let busy = false;
    const render = () => {
      options.stdout.write(
        renderProviderForm({
          state,
          tty: options.stdout.isTTY === true,
        }),
      );
    };
    const cleanup = () => {
      options.stdin.off("keypress", onKeypress);
      if (options.stdin.isTTY) {
        options.stdin.setRawMode(false);
      }
      options.stdout.write(SHOW_CURSOR);
    };
    const openModelStep = async () => {
      busy = true;
      state.error = undefined;
      options.stdout.write(renderModelDiscovery(options.stdout.isTTY === true));
      const discoverModels = options.discoverModels ?? discoverOpenAiModels;
      const result = await discoverModels({
        apiKey: state.apiKey.trim(),
        apiBaseUrl: state.baseUrl.trim(),
      }).catch(
        (): OpenAiModelDiscoveryResult => ({
          kind: "unavailable",
          reason: "model_list_unavailable",
        }),
      );
      if (result.kind === "ok") {
        state.modelOptions = result.models;
        state.modelListStatus = "loaded";
        const defaultIndex = result.models.indexOf(DEFAULT_OPENAI_MODEL);
        state.selectedModelIndex = defaultIndex >= 0 ? defaultIndex : 0;
      } else {
        state.modelOptions = [];
        state.modelListStatus = "unavailable";
        state.selectedModelIndex = 0;
      }
      state.customModel = "";
      state.step = "model";
      busy = false;
      render();
    };
    const onKeypress = (character: string | undefined, key: ProviderKey) => {
      if (busy) {
        return;
      }
      if (key.ctrl === true && key.name === "c") {
        cleanup();
        reject(providerSetupCancelled());
        return;
      }
      if (key.name === "escape") {
        if (state.step === "api-key") {
          state.step = "base-url";
          state.error = undefined;
          render();
          return;
        }
        if (state.step === "model") {
          state.step = "api-key";
          state.error = undefined;
          render();
          return;
        }
        cleanup();
        reject(providerSetupCancelled());
        return;
      }
      if (key.name === "return") {
        if (state.step === "base-url") {
          if (state.baseUrl.trim() === "") {
            state.error = "Base URL is required.";
            render();
            return;
          }
          state.step = "api-key";
          state.error = undefined;
          render();
          return;
        }
        if (state.step === "api-key") {
          if (state.apiKey.trim() === "") {
            state.error = "API key is required.";
            render();
            return;
          }
          void openModelStep();
          return;
        }
        const model = selectedModelValue(state);
        if (model === "") {
          state.error = "Model name is required.";
          render();
          return;
        }
        cleanup();
        resolve({
          baseUrl: state.baseUrl.trim(),
          apiKey: state.apiKey.trim(),
          defaultModel: model,
        });
        return;
      }
      if (state.step === "model" && (key.name === "up" || key.name === "down")) {
        const optionsWithCustom = modelOptionsWithCustom(state);
        const delta = key.name === "up" ? -1 : 1;
        state.selectedModelIndex =
          (selectedModelIndex(state) + delta + optionsWithCustom.length) % optionsWithCustom.length;
        state.error = undefined;
        render();
        return;
      }
      if (key.name === "backspace") {
        if (state.step === "base-url") {
          state.baseUrl = state.baseUrl.slice(0, -1);
        } else if (state.step === "api-key") {
          state.apiKey = state.apiKey.slice(0, -1);
        } else if (selectedModelIndex(state) === (state.modelOptions?.length ?? 0)) {
          state.customModel = (state.customModel ?? "").slice(0, -1);
        }
        state.error = undefined;
        render();
        return;
      }
      if (character !== undefined && character >= " " && character !== "\u007F") {
        if (state.step === "base-url") {
          state.baseUrl += character;
        } else if (state.step === "api-key") {
          state.apiKey += character;
        } else {
          state.selectedModelIndex = state.modelOptions?.length ?? 0;
          state.customModel = `${state.customModel ?? ""}${character}`;
        }
        state.error = undefined;
        render();
      }
    };

    emitKeypressEvents(options.stdin);
    if (options.stdin.isTTY) {
      options.stdin.setRawMode(true);
    }
    options.stdin.on("keypress", onKeypress);
    render();
  });
}

function renderModelDiscovery(tty: boolean): string {
  return [
    CLEAR,
    HIDE_CURSOR,
    renderTuttiTerminalLogo({ tty }),
    "",
    "Provider setup",
    "Looking up available models for this provider.",
    "",
    "Checking model list...",
  ].join("\n");
}

function renderChecking(frame: number, tty: boolean, model: string): string {
  const frames = ["|", "/", "-", "\\"];
  const indicator = frames[frame % frames.length] ?? "|";
  return [
    CLEAR,
    HIDE_CURSOR,
    renderTuttiTerminalLogo({ tty }),
    "",
    "Provider setup",
    "Validating the configured Responses API endpoint.",
    "",
    `${indicator} Checking provider connection with ${model}...`,
  ].join("\n");
}

export async function runProviderSetupTui(options: {
  tuttiHome: string;
  projectId: ProjectId;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  configureProvider?: typeof configureProjectOpenAiProvider;
}): Promise<ProviderSetupResult> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new LaunchError(
      "provider_configuration_required",
      "Provider setup requires an interactive terminal.",
      "Run `tenso provider setup` from an interactive terminal.",
    );
  }

  let initialBaseUrl: string | undefined;
  let initialApiKey = "";
  let initialStep: ProviderSetupStep = "base-url";
  let initialError: string | undefined;
  while (true) {
    const input = await readProviderForm({
      ...(initialBaseUrl === undefined ? {} : { initialBaseUrl }),
      ...(initialApiKey === "" ? {} : { initialApiKey }),
      initialStep,
      ...(initialError === undefined ? {} : { initialError }),
      stdin,
      stdout,
    });
    initialBaseUrl = input.baseUrl;
    initialApiKey = input.apiKey;
    initialStep = "api-key";
    let frame = 0;
    const interval = setInterval(() => {
      stdout.write(renderChecking(frame, stdout.isTTY === true, input.defaultModel));
      frame += 1;
    }, 120);

    try {
      stdout.write(renderChecking(frame, stdout.isTTY === true, input.defaultModel));
      const result = await (options.configureProvider ?? configureProjectOpenAiProvider)({
        tuttiHome: options.tuttiHome,
        projectId: options.projectId,
        apiBaseUrl: input.baseUrl,
        apiKey: input.apiKey,
        defaultModel: input.defaultModel,
      });
      clearInterval(interval);
      stdout.write(SHOW_CURSOR);
      if (result.kind === "configured") {
        return {
          base_url: input.baseUrl,
          redacted_key: result.projection.redacted_key,
          default_model: result.projection.default_model,
          validated_at: result.projection.validated_at,
        };
      }

      writeProviderSetupValidationLog({
        tuttiHome: options.tuttiHome,
        event: {
          event: "provider_validation_failed",
          project_id: options.projectId,
          reason: result.reason,
          retryable: result.retryable,
          ...(result.diagnostic === undefined ? {} : { diagnostic: result.diagnostic }),
        },
      });
      initialError = providerValidationFailureMessage(result);
    } catch (error) {
      clearInterval(interval);
      stdout.write(SHOW_CURSOR);
      if (error instanceof LaunchError) {
        throw error;
      }
      const logged = writeProviderSetupValidationLog({
        tuttiHome: options.tuttiHome,
        event: {
          event: "provider_validation_exception",
          project_id: options.projectId,
          error,
        },
      });
      initialError = providerValidationExceptionMessage(logged);
    }
  }
}
