import type { ReactNode } from "react";
import type { ProjectInvitations } from "@tutti/shared/schemas/api";
import { Copy, Mail, UserRoundPlus } from "lucide-react";
import { ActionButton, QuietButton, TextButton, IconButton } from "../button.js";
import { FormField, FormMessage, InputShell } from "../primitives/index.js";
import { useUiText, useFailureLocale } from "../failure-notice.js";
import { ProductEntryDialog } from "./index.js";
import { DesktopSettingAction } from "./desktop-content.js";

export function ProjectInviteButton({
  onClick,
  presentation = "button",
}: {
  onClick: () => void;
  presentation?: "button" | "icon" | "settings";
}) {
  const t = useUiText();
  if (presentation === "settings")
    return (
      <DesktopSettingAction label={t("Project sharing")} hint={t("Invite")} onClick={onClick} />
    );
  if (presentation === "icon")
    return (
      <IconButton
        type="button"
        appearance="plain"
        label={t("Invite")}
        icon={<UserRoundPlus aria-hidden="true" />}
        onClick={onClick}
      />
    );
  return (
    <QuietButton type="button" onClick={onClick}>
      <UserRoundPlus aria-hidden="true" />
      {t("Invite")}
    </QuietButton>
  );
}

/** Shared App/Web presentation. Authority and delivery state come from Relay. */
export function ProjectShareDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectName: string;
  data?: ProjectInvitations | undefined;
  email: string;
  onEmailChange: (value: string) => void;
  busy: boolean;
  copied: boolean;
  notice?: string | undefined;
  error?: ReactNode;
  onSend: (email: string) => void;
  onCopy: () => void;
  onRevoke: (ref: string) => void;
  onRetry: () => void;
}) {
  const t = useUiText();
  const data = props.data;
  const locale = useFailureLocale();
  const states = {
    queued: t("Sending invitation…"),
    sent: t("Invitation sent"),
    failed: t("Not sent"),
    joined: t("Joined"),
  };
  return (
    <ProductEntryDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("Invite to {0}", { "0": props.projectName })}
      className="project-share-dialog"
    >
      {!data ? (
        <div className="project-share-loading">
          {props.error || t("Loading…")}
          {props.error ? <QuietButton onClick={props.onRetry}>{t("Retry")}</QuietButton> : null}
        </div>
      ) : (
        <div className="project-share-content">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!props.busy && props.email.trim()) props.onSend(props.email);
            }}
          >
            <FormField label={t("Invite by email")}>
              <div className="project-share-input-row">
                <InputShell
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  placeholder={t("Email address")}
                  value={props.email}
                  onChange={(event) => props.onEmailChange(event.target.value)}
                  disabled={!data.email_enabled}
                />
                <ActionButton
                  type="submit"
                  disabled={props.busy || !data.email_enabled || !props.email.trim()}
                >
                  <Mail aria-hidden="true" />
                  {t("Send invite")}
                </ActionButton>
              </div>
            </FormField>
            {!data.email_enabled ? (
              <p className="project-share-note">
                {t("Email invitations are unavailable. Share a link instead.")}
              </p>
            ) : null}
          </form>
          <section className="project-share-link" aria-label={t("Invite link")}>
            <div className="project-share-heading">
              <span>{t("Invite link")}</span>
              <QuietButton type="button" disabled={props.busy || !data.link} onClick={props.onCopy}>
                <Copy aria-hidden="true" />
                {props.copied ? t("Copied") : t("Copy link")}
              </QuietButton>
            </div>
            <p className="project-share-note">
              {data.link
                ? t("Anyone with this link can join until {0}.", {
                    "0": new Intl.DateTimeFormat(locale, {
                      month: "short",
                      day: "numeric",
                    }).format(new Date(data.link.expires_at)),
                  })
                : t("Preparing invitation link…")}
            </p>
          </section>
          {props.notice ? (
            <p role="status" className="project-share-note">
              {props.notice}
            </p>
          ) : null}
          {props.error ? <FormMessage>{props.error}</FormMessage> : null}
          {data.emails.length ? (
            <section className="project-share-emails" aria-label={t("Email invitations")}>
              {data.emails.map((row) => (
                <div className="project-share-email" key={row.invitation_ref}>
                  <div className="project-share-recipient">
                    <span title={row.email}>{row.email}</span>
                    <small>{states[row.state]}</small>
                  </div>
                  <div className="project-share-controls">
                    {row.can_resend ? (
                      <TextButton disabled={props.busy} onClick={() => props.onSend(row.email)}>
                        {t("Resend")}
                      </TextButton>
                    ) : null}
                    {data.can_manage && row.state !== "joined" ? (
                      <TextButton
                        disabled={props.busy}
                        onClick={() => props.onRevoke(row.invitation_ref)}
                      >
                        {t("Revoke")}
                      </TextButton>
                    ) : null}
                  </div>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      )}
    </ProductEntryDialog>
  );
}
