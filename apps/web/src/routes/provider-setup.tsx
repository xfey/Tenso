import { useUiText } from "@tutti/ui";
import { englishText, type UiTranslator } from "@tutti/shared/i18n";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { openProject, requestJson, type ProviderConfigProjection } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";

import { ProviderSetupPageView, type ProviderSetupFormState } from "../ui/pages/index.js";
import { apiOptions, navigate, navigateToOpenUrl, readableError, relayBaseUrl } from "./shared.js";
import { providerSetupOpenTarget, type HostLocalLaunchStatus } from "./provider-setup-open.js";

const DEFAULT_MODEL = "gpt-5.5";
const HOST_LOCAL_BASE_URL = "/host-local/v1";

type ConfigureProviderPayload = {
  api_key: string;
  base_url?: string;
  default_model?: string;
};

type HostLocalProjectProjection = {
  display_name: string;
};

type UpdateHostLocalProjectPayload = {
  display_name: string;
};

type OpenConfiguredProjectInput = {
  relayProjectRef: RelayProjectRef;
};

function setupToken(): string {
  return new URL(window.location.href).searchParams.get("token")?.trim() ?? "";
}

function hostLocalTransport(token: string) {
  return {
    baseUrl: HOST_LOCAL_BASE_URL,
    credentials: "same-origin" as const,
    headers: {
      authorization: `Bearer ${token}`,
    },
  };
}

function getProviderConfig(token: string): Promise<ProviderConfigProjection> {
  return requestJson<ProviderConfigProjection>(hostLocalTransport(token), "/provider/config");
}

function getLaunchStatus(token: string): Promise<HostLocalLaunchStatus> {
  return requestJson<HostLocalLaunchStatus>(hostLocalTransport(token), "/launch-status");
}

function getHostLocalProject(token: string): Promise<HostLocalProjectProjection> {
  return requestJson<HostLocalProjectProjection>(hostLocalTransport(token), "/project");
}

function updateHostLocalProject(
  token: string,
  payload: UpdateHostLocalProjectPayload,
): Promise<HostLocalProjectProjection> {
  return requestJson<HostLocalProjectProjection>(hostLocalTransport(token), "/project", {
    method: "POST",
    body: payload,
  });
}

function configureProvider(
  token: string,
  payload: ConfigureProviderPayload,
): Promise<ProviderConfigProjection> {
  return requestJson<ProviderConfigProjection>(hostLocalTransport(token), "/provider/config", {
    method: "POST",
    body: payload,
  });
}

function statusLabel(
  providerConfig: ProviderConfigProjection | undefined,
  t: UiTranslator = englishText,
): string {
  if (providerConfig === undefined) {
    return t("Loading");
  }
  if (providerConfig.status === "configured") {
    return t("Configured");
  }
  if (providerConfig.status === "invalid") {
    return t("Invalid");
  }

  return t("not configured");
}

function errorLabel(error: unknown): string {
  return readableError(error, "settings");
}

export function ProviderSetupPage() {
  const t = useUiText();

  const token = setupToken();
  const tokenMissing = token === "";
  const [form, setForm] = useState<ProviderSetupFormState>({
    projectName: "",
    apiKey: "",
    baseUrl: "",
    defaultModel: DEFAULT_MODEL,
  });
  const [success, setSuccess] = useState<string | null>(null);
  const [openProjectError, setOpenProjectError] = useState<
    { source: string } | { error: unknown } | null
  >(null);
  const openProjectRequestedRef = useRef(false);
  const providerQuery = useQuery({
    queryKey: ["host-local", "provider-config", token],
    queryFn: () => getProviderConfig(token),
    enabled: !tokenMissing,
  });
  const launchStatusQuery = useQuery({
    queryKey: ["host-local", "launch-status", token],
    queryFn: () => getLaunchStatus(token),
    enabled: !tokenMissing,
  });
  const projectQuery = useQuery({
    queryKey: ["host-local", "project", token],
    queryFn: () => getHostLocalProject(token),
    enabled: !tokenMissing,
  });
  const launchStatus = launchStatusQuery.data;
  const openProjectMutation = useMutation({
    mutationFn: (input: OpenConfiguredProjectInput) =>
      openProject(apiOptions, input.relayProjectRef),
    onSuccess: (response) => {
      if (response.disposition.kind === "opened" && response.result?.open_url !== undefined) {
        navigateToOpenUrl(response.result.open_url);
        return;
      }

      setOpenProjectError({ source: "Host is offline" });
    },
    onError: (openError) => {
      setOpenProjectError({ error: openError });
    },
  });
  const mutation = useMutation({
    mutationFn: async () => {
      const projectName = form.projectName.trim();
      const currentProjectName = projectQuery.data?.display_name.trim() ?? "";
      if (projectName !== "" && projectName !== currentProjectName) {
        await updateHostLocalProject(token, { display_name: projectName });
      }

      const payload: ConfigureProviderPayload = {
        api_key: form.apiKey.trim(),
      };
      const baseUrl = form.baseUrl.trim();
      const defaultModel = form.defaultModel.trim();
      if (baseUrl !== "") {
        payload.base_url = baseUrl;
      }
      if (defaultModel !== "") {
        payload.default_model = defaultModel;
      }

      return await configureProvider(token, payload);
    },
    onSuccess: () => {
      setSuccess("Provider saved.");
      setForm((current) => ({ ...current, apiKey: "" }));
      void projectQuery.refetch();
      void providerQuery.refetch();
      void openProjectAfterSetup();
    },
  });
  const providerConfig = providerQuery.data;
  useEffect(() => {
    const displayName = projectQuery.data?.display_name;
    if (displayName === undefined) {
      return;
    }

    setForm((current) =>
      current.projectName.trim() === "" ? { ...current, projectName: displayName } : current,
    );
  }, [projectQuery.data?.display_name]);
  useEffect(() => {
    if (tokenMissing || providerConfig?.status !== "configured") {
      return;
    }

    void openProjectAfterSetup();
  }, [providerConfig?.status, tokenMissing]);

  const error = tokenMissing
    ? t("Setup token is missing.")
    : projectQuery.error !== null
      ? errorLabel(projectQuery.error)
      : providerQuery.error !== null
        ? errorLabel(providerQuery.error)
        : mutation.error === null
          ? openProjectError === null
            ? null
            : "source" in openProjectError
              ? t(openProjectError.source)
              : readableError(openProjectError.error)
          : errorLabel(mutation.error);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSuccess(null);
    setOpenProjectError(null);
    openProjectRequestedRef.current = false;
    if (!tokenMissing && form.apiKey.trim() !== "" && form.projectName.trim() !== "") {
      mutation.mutate();
    }
  }

  async function openProjectAfterSetup(): Promise<void> {
    if (openProjectRequestedRef.current) {
      return;
    }
    openProjectRequestedRef.current = true;

    const currentLaunchStatus = launchStatus ?? (await launchStatusQuery.refetch()).data;
    const target = providerSetupOpenTarget(currentLaunchStatus, {
      currentOrigin: window.location.origin,
      relayBaseUrl,
    });
    if (target.kind === "join") {
      window.location.assign(target.joinUrl);
      return;
    }
    if (target.kind === "unavailable") {
      setOpenProjectError({ source: target.message });
      return;
    }

    openProjectMutation.mutate({ relayProjectRef: target.relayProjectRef });
  }

  return (
    <ProviderSetupPageView
      form={form}
      statusLabel={statusLabel(providerConfig, t)}
      configured={providerConfig?.status === "configured"}
      loading={providerQuery.isLoading || projectQuery.isLoading}
      pending={mutation.isPending}
      tokenMissing={tokenMissing}
      error={error}
      success={success ? t(success) : null}
      openProjectPending={openProjectMutation.isPending}
      onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
      onSubmit={submit}
      onRetry={() => void providerQuery.refetch()}
      onBrandClick={() => navigate("/")}
    />
  );
}
