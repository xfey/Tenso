import {
  CodexAppServerSmokeError,
  type ResolvedCodexAppServerSmokeProviderInput,
} from "./smoke-types.js";

export function resolveCodexAppServerSmokeProviderInput(options: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
} = {}): ResolvedCodexAppServerSmokeProviderInput {
  const env = options.env ?? process.env;
  const envApiKey = env.TUTTI_API_KEY;
  if (envApiKey !== undefined && envApiKey.trim() !== "") {
    const input: ResolvedCodexAppServerSmokeProviderInput = {
      source: "env",
      apiKey: envApiKey,
    };

    if (env.TUTTI_BASE_URL !== undefined && env.TUTTI_BASE_URL.trim() !== "") {
      input.apiBaseUrl = env.TUTTI_BASE_URL;
    }
    if (env.TUTTI_MODEL !== undefined && env.TUTTI_MODEL.trim() !== "") {
      input.defaultModel = env.TUTTI_MODEL;
    }

    return input;
  }

  throw new CodexAppServerSmokeError(
    "missing_provider_credential",
    "Set TUTTI_API_KEY for the live app-server smoke.",
  );
}
