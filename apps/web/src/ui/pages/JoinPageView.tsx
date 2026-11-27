import { useUiText } from "@tutti/ui";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, RadioTower, TriangleAlert } from "lucide-react";
import {
  AccountRow,
  ActionButton,
  AuthCard,
  EmptyState,
  FormMessage,
  InviteSummary,
  QuietButton,
  useDesktopLayout,
  PreparationProgress,
} from "@tutti/ui";

import { TuttiAuthPage } from "../product-page.js";
import { LoginFormFields, type LoginFormProps } from "./LoginPageView.js";

export type JoinNextKind =
  | "email_mismatch"
  | "loading"
  | "error"
  | "invalid_or_expired"
  | "login_required"
  | "accept_join"
  | "open_workspace"
  | "host_offline";

export type JoinPageViewProps = {
  projectName: string;
  description: string;
  hostLabel: string;
  hostOnline: boolean;
  nextKind: JoinNextKind;
  accountLabel: string | null;
  membershipLabel: string | null;
  actionPending: boolean;
  error: string | null;
  loginForm?: LoginFormProps;
  onBrandClick: () => void;
  onRetry?: () => void;
  onAccept: () => void;
  onOpen: () => void;
  onSwitchAccount?: (() => void) | undefined;
};

function JoinAction({
  nextKind,
  actionPending,
  loginForm,
  onRetry,
  onAccept,
  onOpen,
  onSwitchAccount,
}: Pick<
  JoinPageViewProps,
  "nextKind" | "actionPending" | "loginForm" | "onRetry" | "onAccept" | "onOpen" | "onSwitchAccount"
>) {
  const t = useUiText();

  if (nextKind === "email_mismatch") {
    return (
      <QuietButton type="button" disabled={actionPending} onClick={onSwitchAccount}>
        {t("Switch account")}
      </QuietButton>
    );
  }

  if (nextKind === "loading") {
    return (
      <QuietButton type="button" disabled>
        {t("Loading")}
      </QuietButton>
    );
  }

  if (nextKind === "error") {
    return (
      <QuietButton type="button" onClick={onRetry}>
        {t("Retry")}
      </QuietButton>
    );
  }

  if (nextKind === "invalid_or_expired") {
    return (
      <QuietButton type="button" disabled>
        <TriangleAlert aria-hidden="true" />
        {t("Invalid invite")}
      </QuietButton>
    );
  }

  if (nextKind === "login_required") {
    const actionLabel =
      loginForm?.phase === "profile"
        ? t("Save name")
        : loginForm?.phase === "code"
          ? t("Verify email code")
          : t("Send code");
    const busyLabel =
      loginForm?.phase === "profile"
        ? t("Saving")
        : loginForm?.phase === "code"
          ? t("Verifying")
          : t("Sending code");

    return (
      <ActionButton type="submit" disabled={actionPending || loginForm?.submitDisabled === true}>
        {actionPending ? busyLabel : actionLabel}
        <ArrowRight aria-hidden="true" />
      </ActionButton>
    );
  }

  if (nextKind === "accept_join") {
    return (
      <ActionButton type="button" disabled={actionPending} onClick={onAccept}>
        {actionPending ? t("Joining") : t("Accept and open workspace")}
        <ArrowRight aria-hidden="true" />
      </ActionButton>
    );
  }

  if (nextKind === "open_workspace") {
    return (
      <ActionButton type="button" disabled={actionPending} onClick={onOpen}>
        {actionPending ? t("Opening") : t("Open workspace")}
        <ArrowRight aria-hidden="true" />
      </ActionButton>
    );
  }

  return (
    <QuietButton type="button" disabled>
      <RadioTower aria-hidden="true" />
      {t("Host offline")}
    </QuietButton>
  );
}

function StatusBody({ nextKind, error }: Pick<JoinPageViewProps, "nextKind" | "error">): ReactNode {
  const t = useUiText();

  if (nextKind === "email_mismatch")
    return <p>{t("Sign in with the email address that received this invitation.")}</p>;

  if (nextKind === "loading") {
    return null;
  }

  if (nextKind === "error") {
    return (
      <EmptyState tone="error" icon={<TriangleAlert aria-hidden="true" />}>
        {error ?? t("Invite unavailable")}
      </EmptyState>
    );
  }

  if (nextKind === "invalid_or_expired") {
    return (
      <EmptyState tone="error" icon={<TriangleAlert aria-hidden="true" />}>
        {t("Join token is invalid or expired")}
      </EmptyState>
    );
  }

  if (nextKind === "host_offline") {
    return (
      <EmptyState tone="warning" icon={<RadioTower aria-hidden="true" />}>
        {t("Host is offline")}
      </EmptyState>
    );
  }

  return null;
}

export function JoinPageView({
  projectName,
  description,
  hostLabel,
  hostOnline,
  nextKind,
  accountLabel,
  membershipLabel,
  actionPending,
  error,
  loginForm,
  onBrandClick,
  onRetry,
  onAccept,
  onOpen,
  onSwitchAccount,
}: JoinPageViewProps) {
  const t = useUiText();

  const desktop = useDesktopLayout();
  const isLoginRequired = nextKind === "login_required" && loginForm !== undefined;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    if (isLoginRequired) {
      loginForm.onSubmit(event);
      return;
    }

    event.preventDefault();
  };

  if (desktop && !isLoginRequired)
    return (
      <section className="desktop-join" aria-label={t("Join project")}>
        <h1>{projectName || t("Join project")}</h1>
        {nextKind === "loading" || actionPending ? (
          <PreparationProgress
            label={actionPending ? t("Opening project…") : t("Checking invitation…")}
          />
        ) : (
          <>
            <p>
              {nextKind === "open_workspace"
                ? t("Your workspace is ready.")
                : t("Join this shared workspace.")}
            </p>
            <StatusBody nextKind={nextKind} error={error} />
            {error && nextKind !== "error" ? <FormMessage>{error}</FormMessage> : null}
            <JoinAction
              nextKind={nextKind}
              actionPending={actionPending}
              onAccept={onAccept}
              onOpen={onOpen}
              onSwitchAccount={onSwitchAccount}
              {...(onRetry ? { onRetry } : {})}
            />
          </>
        )}
      </section>
    );

  return (
    <TuttiAuthPage label={t("Join project")} onBrandClick={onBrandClick}>
      <AuthCard
        title={t("Join project")}
        description={description}
        onSubmit={submit}
        action={
          <JoinAction
            nextKind={nextKind}
            actionPending={isLoginRequired ? loginForm.pending : actionPending}
            {...(isLoginRequired ? { loginForm } : {})}
            onAccept={onAccept}
            onOpen={onOpen}
            onSwitchAccount={onSwitchAccount}
            {...(onRetry === undefined ? {} : { onRetry })}
          />
        }
        secondaryAction={
          isLoginRequired && loginForm.phase === "code" && loginForm.onBack !== undefined ? (
            <QuietButton type="button" onClick={loginForm.onBack} disabled={loginForm.pending}>
              <ArrowLeft aria-hidden="true" />
              {t("Change email")}
            </QuietButton>
          ) : undefined
        }
        feedback={
          <>
            {isLoginRequired && loginForm.error !== null ? (
              <FormMessage>{loginForm.error}</FormMessage>
            ) : null}
            <StatusBody nextKind={nextKind} error={error} />
            {error === null || nextKind === "error" ? null : <FormMessage>{error}</FormMessage>}
          </>
        }
      >
        <InviteSummary projectName={projectName} hostLabel={hostLabel} hostOnline={hostOnline} />
        {isLoginRequired ? (
          <>
            <LoginFormFields
              phase={loginForm.phase}
              form={loginForm.form}
              onChange={loginForm.onChange}
            />
          </>
        ) : (
          <AccountRow
            label={accountLabel === null ? t("Account") : t("Signed in as")}
            value={accountLabel ?? t("Sign in required")}
            action={
              membershipLabel === null ? null : (
                <span className="quiet-link">{membershipLabel}</span>
              )
            }
          />
        )}
      </AuthCard>
    </TuttiAuthPage>
  );
}
