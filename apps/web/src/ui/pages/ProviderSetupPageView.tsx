import { useUiText } from "@tutti/ui";
import type { FormEvent } from "react";
import { ArrowRight, CheckCircle2, KeyRound, Save, TriangleAlert } from "lucide-react";
import {
  AccountRow,
  ActionButton,
  AuthCard,
  EmptyState,
  FormField,
  FormMessage,
  InputShell,
  InviteSummary,
  QuietButton,
} from "@tutti/ui";

import { TuttiAuthPage } from "../product-page.js";

export type ProviderSetupFormState = {
  projectName: string;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
};

export type ProviderSetupPageViewProps = {
  form: ProviderSetupFormState;
  statusLabel: string;
  configured: boolean;
  loading: boolean;
  pending: boolean;
  openProjectPending?: boolean;
  tokenMissing: boolean;
  error: string | null;
  success: string | null;
  onChange: (patch: Partial<ProviderSetupFormState>) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onRetry: () => void;
  onBrandClick: () => void;
};

function ProviderSetupFields({
  form,
  pending,
  tokenMissing,
  onChange,
}: Pick<ProviderSetupPageViewProps, "form" | "pending" | "tokenMissing" | "onChange">) {
  const t = useUiText();

  return (
    <div className="form-stack">
      <FormField label={t("Project name")}>
        <InputShell
          autoComplete="off"
          disabled={pending || tokenMissing}
          type="text"
          value={form.projectName}
          onChange={(event) => onChange({ projectName: event.target.value })}
          placeholder={t("My project")}
        />
      </FormField>
      <FormField label={t("OpenAI API key")}>
        <InputShell
          autoComplete="off"
          disabled={pending || tokenMissing}
          type="password"
          value={form.apiKey}
          onChange={(event) => onChange({ apiKey: event.target.value })}
          placeholder="sk-..."
        />
      </FormField>
      <FormField label={t("Base URL")}>
        <InputShell
          autoComplete="off"
          disabled={pending || tokenMissing}
          type="url"
          value={form.baseUrl}
          onChange={(event) => onChange({ baseUrl: event.target.value })}
          placeholder="https://api.openai.com/v1"
        />
      </FormField>
      <FormField label={t("Default model")}>
        <InputShell
          autoComplete="off"
          disabled={pending || tokenMissing}
          type="text"
          value={form.defaultModel}
          onChange={(event) => onChange({ defaultModel: event.target.value })}
          placeholder="gpt-5.5"
        />
      </FormField>
    </div>
  );
}

export function ProviderSetupPageView({
  form,
  statusLabel,
  configured,
  loading,
  pending,
  openProjectPending = false,
  tokenMissing,
  error,
  success,
  onChange,
  onSubmit,
  onRetry,
  onBrandClick,
}: ProviderSetupPageViewProps) {
  const t = useUiText();

  const formPending = pending || openProjectPending;

  return (
    <TuttiAuthPage label={t("Project setup")} onBrandClick={onBrandClick}>
      <AuthCard
        title={t("Project setup")}
        description={t("Configure the provider for this project.")}
        size="wide"
        onSubmit={onSubmit}
        action={
          tokenMissing ? (
            <QuietButton type="button" disabled>
              <TriangleAlert aria-hidden="true" />
              {t("Missing token")}
            </QuietButton>
          ) : error !== null && loading ? (
            <QuietButton type="button" onClick={onRetry}>
              {t("Retry")}
            </QuietButton>
          ) : openProjectPending ? (
            <QuietButton type="button" disabled>
              <ArrowRight aria-hidden="true" />
              {t("Opening project")}
            </QuietButton>
          ) : (
            <ActionButton
              type="submit"
              disabled={pending || form.apiKey.trim() === "" || form.projectName.trim() === ""}
            >
              {pending ? t("Saving") : t("Save provider")}
              <Save aria-hidden="true" />
            </ActionButton>
          )
        }
        feedback={
          <>
            {success === null ? null : (
              <EmptyState icon={<CheckCircle2 aria-hidden="true" />}>{success}</EmptyState>
            )}
            {error === null ? null : <FormMessage>{error}</FormMessage>}
          </>
        }
      >
        <InviteSummary
          projectName={t("OpenAI provider")}
          hostLabel={statusLabel}
          hostOnline={configured}
          members={<KeyRound aria-hidden="true" />}
        />
        <AccountRow
          label={t("Status")}
          value={loading ? t("Loading") : statusLabel}
          action={configured ? <CheckCircle2 aria-hidden="true" /> : null}
        />
        <ProviderSetupFields
          form={form}
          pending={formPending}
          tokenMissing={tokenMissing}
          onChange={onChange}
        />
      </AuthCard>
    </TuttiAuthPage>
  );
}
