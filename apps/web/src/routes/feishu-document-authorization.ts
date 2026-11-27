import {
  bootstrapFeishuDocumentAuthorization,
  exchangeFeishuDocumentAuthorization,
} from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import type { FeishuDocumentAuthorizationProfile } from "@tutti/shared/schemas/api";
import type { FeishuRequestDiagnostics } from "@tutti/shared/utils";
import { FeishuProjectOpenError } from "./feishu-diagnostics.js";
import { authorizeFeishuH5 } from "./feishu-h5-auth.js";
import { feishuApiOptions as apiOptions } from "./feishu-api.js";

export async function ensureFeishuDocumentAuthorization(
  relayProjectRef: RelayProjectRef,
  diagnostics: FeishuRequestDiagnostics,
  profile: FeishuDocumentAuthorizationProfile = "docx",
): Promise<void> {
  let bootstrap;
  try {
    bootstrap = await bootstrapFeishuDocumentAuthorization(apiOptions, relayProjectRef, {
      diagnostics,
      profile,
    });
  } catch (error) {
    throw new FeishuProjectOpenError("document_authorization_bootstrap", error, diagnostics);
  }

  let authorizationCode: string;
  try {
    authorizationCode = await authorizeFeishuH5({
      appId: bootstrap.app_id,
      state: bootstrap.state,
      scopes: bootstrap.authorization_scopes,
      allowLegacyFallback: false,
    });
  } catch (error) {
    throw new FeishuProjectOpenError("document_authorization_request_access", error, diagnostics);
  }

  try {
    await exchangeFeishuDocumentAuthorization(
      apiOptions,
      {
        relayProjectRef,
        state: bootstrap.state,
        authorizationCode,
      },
      { diagnostics },
    );
  } catch (error) {
    throw new FeishuProjectOpenError("document_authorization_exchange", error, diagnostics);
  }
}
