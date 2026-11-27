import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ProjectId } from "@tutti/shared/ids";
import { resolveOpenAiProviderConfig } from "../providers/openai/provider-config.js";
import { readOpenAiApiKeyCredential } from "../providers/openai/credential-store.js";
import { runReferenceFreshnessSmoke } from "./reference-freshness-smoke.js";

async function main() {
  const { values } = parseArgs({
    options: {
      "project-id": { type: "string" },
      "tutti-home": { type: "string" },
      "reread-only": { type: "boolean" },
    },
  });
  if (!/^prj_[0-9A-Z]{26}$/u.test(values["project-id"] ?? ""))
    throw new Error("invalid_project_id");
  const projectId = values["project-id"] as ProjectId;
  const tuttiHome = values["tutti-home"] ?? join(homedir(), ".tutti");
  const provider = resolveOpenAiProviderConfig({ tuttiHome, projectId });
  if (provider.kind === "unavailable") throw new Error("provider_unavailable");
  const credential = readOpenAiApiKeyCredential(
    tuttiHome,
    projectId,
    provider.config.credential_ref,
  );
  // Read only the selected project's provider configuration; never its documents or database.
  await runReferenceFreshnessSmoke({
    apiKey: credential.secret,
    model: provider.config.default_model,
    rereadOnly: values["reread-only"] ?? false,
    ...(provider.config.api_base_url === undefined
      ? {}
      : { apiBaseUrl: provider.config.api_base_url }),
    report: (result) => console.log(JSON.stringify(result)),
  });
  console.log(JSON.stringify({ status: "passed", cases: values["reread-only"] ? 2 : 7 }));
}

void main().catch(() => {
  // Provider errors and assertion messages can contain private runtime details.
  console.error(
    JSON.stringify({ status: "failed", reason_code: "reference_freshness_smoke_failed" }),
  );
  process.exitCode = 1;
});
