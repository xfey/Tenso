import { useUiText } from "@tutti/ui";
import {
  ActionButton,
  AuthCard,
  FormMessage,
  LocalConsoleFieldGroup,
  QuietButton,
} from "@tutti/ui";
import { TuttiAuthPage } from "../product-page.js";

export function ManagedProjectConsentPageView(props: {
  projectName: string;
  surface: string;
  accountEmail: string;
  pending: boolean;
  authorized: boolean;
  expired: boolean;
  error: string | null;
  onAuthorize: () => void;
  onSignInAgain: () => void;
  onBrandClick: () => void;
}) {
  const t = useUiText();

  return (
    <TuttiAuthPage label={t("Tenso trial access")} onBrandClick={props.onBrandClick}>
      <AuthCard
        title={props.authorized ? t("Trial access authorized") : t("Authorize Tenso trial")}
        description={
          props.authorized
            ? t(
                "Local Console will verify this authorization, check model access and start the project. You can return to Local Console.",
              )
            : t("Confirm only if you started this request in Local Console on your computer.")
        }
        onSubmit={(event) => {
          event.preventDefault();
          props.onAuthorize();
        }}
        action={
          props.authorized ? undefined : (
            <ActionButton type="submit" disabled={props.pending || props.expired}>
              {props.pending ? t("Authorizing") : t("Authorize trial access")}
            </ActionButton>
          )
        }
        feedback={props.error === null ? undefined : <FormMessage>{props.error}</FormMessage>}
      >
        <LocalConsoleFieldGroup title={props.projectName} description={`${props.surface} · Tenso`}>
          <p>
            {t("Account:")} {props.accountEmail}
          </p>
        </LocalConsoleFieldGroup>
        {props.authorized ? null : (
          <>
            <p>
              {t(
                "This computer may run AI tasks for this project, including team requests and background work, using your test allowance. There is no payment or recharge authorization.",
              )}
            </p>
            <p>
              {t(
                "Access continues until revoked. Signing out does not stop authorized project work.",
              )}
            </p>
            {props.expired ? (
              <FormMessage>{t("This request expired. Start again in Local Console.")}</FormMessage>
            ) : null}
            <QuietButton type="button" disabled={props.pending} onClick={props.onSignInAgain}>
              {t("Sign in again / switch account")}
            </QuietButton>
          </>
        )}
      </AuthCard>
    </TuttiAuthPage>
  );
}
