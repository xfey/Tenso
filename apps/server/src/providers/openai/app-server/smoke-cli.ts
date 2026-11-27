import {
  CodexAppServerSmokeError,
  resolveCodexAppServerSmokeProviderInput,
  runCodexAppServerNoWriteSmoke,
} from "./smoke.js";

function readBooleanFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function main(): Promise<void> {
  const providerInput = resolveCodexAppServerSmokeProviderInput();
  const smokeOptions: Parameters<typeof runCodexAppServerNoWriteSmoke>[0] = {
    apiKey: providerInput.apiKey,
    keepTemp: readBooleanFlag("--keep-temp"),
    strictLeakCheck: readBooleanFlag("--strict-leak-check"),
  };
  if (providerInput.apiBaseUrl !== undefined) {
    smokeOptions.apiBaseUrl = providerInput.apiBaseUrl;
  }
  if (providerInput.defaultModel !== undefined) {
    smokeOptions.defaultModel = providerInput.defaultModel;
  }

  const result = await runCodexAppServerNoWriteSmoke(smokeOptions);

  console.log(
    JSON.stringify(
      {
        provider_source: providerInput.source,
        ...result,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  if (error instanceof CodexAppServerSmokeError) {
    console.error(
      JSON.stringify(
        {
          status: "failed",
          code: error.code,
          message: error.message,
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  console.error(
    JSON.stringify(
      {
        status: "failed",
        code: "unexpected_error",
        message,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
});
