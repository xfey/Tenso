import { useUiText } from "@tutti/ui";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  ActionButton,
  AuthCard,
  FormField,
  FormMessage,
  InputShell,
  ProductEntryAuthForm,
  QuietButton,
} from "@tutti/ui";

import { TuttiHomepageLoginPage } from "../product-page.js";

export type LoginFormState = {
  email: string;
  displayName: string;
  code: string;
};

export type LoginFormProps = {
  phase: "identity" | "code" | "profile";
  form: LoginFormState;
  pending: boolean;
  error: string | null;
  submitDisabled: boolean;
  challengeEmailHint?: string | null;
  submitLabel?: string;
  pendingLabel?: string;
  onChange: (patch: Partial<LoginFormState>) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onBack?: () => void;
};

export function LoginFormFields({
  phase,
  form,
  onChange,
}: Pick<LoginFormProps, "phase" | "form" | "onChange">) {
  const t = useUiText();

  if (phase === "code") {
    return (
      <div className="form-stack">
        <FormField label={t("Email verification code")}>
          <InputShell
            autoComplete="one-time-code"
            inputMode="numeric"
            type="text"
            value={form.code}
            onChange={(event) => onChange({ code: event.target.value })}
            placeholder={t("Enter email code")}
            maxLength={6}
          />
        </FormField>
      </div>
    );
  }

  if (phase === "profile") {
    return (
      <div className="form-stack">
        <FormField label={t("Display name")}>
          <InputShell
            autoComplete="name"
            type="text"
            value={form.displayName}
            onChange={(event) => onChange({ displayName: event.target.value })}
            placeholder={t("Your name")}
          />
        </FormField>
      </div>
    );
  }

  return (
    <div className="form-stack">
      <FormField label={t("Email")}>
        <InputShell
          autoComplete="email"
          type="email"
          value={form.email}
          onChange={(event) => onChange({ email: event.target.value })}
          placeholder="alex@example.com"
        />
      </FormField>
    </div>
  );
}

function LoginFormSurface({
  surface,
  phase,
  form,
  pending,
  error,
  submitDisabled,
  submitLabel,
  pendingLabel,
  onChange,
  onSubmit,
  onBack,
}: LoginFormProps & { surface: "card" | "rail" }) {
  const t = useUiText();

  const actionLabel =
    submitLabel ??
    (phase === "profile"
      ? t("Save name")
      : phase === "code"
        ? t("Verify email code")
        : t("Send code"));
  const busyLabel =
    pendingLabel ??
    (phase === "profile" ? t("Saving") : phase === "code" ? t("Verifying") : t("Sending code"));

  const surfaceProps = {
    title: phase === "profile" ? t("Choose display name") : t("Sign in"),
    description:
      phase === "profile"
        ? t("Set the name your teammates will see.")
        : phase === "code"
          ? t("Enter your email verification code.")
          : null,
    onSubmit,
    action: (
      <ActionButton type="submit" disabled={submitDisabled || pending}>
        {pending ? busyLabel : actionLabel}
        <ArrowRight aria-hidden="true" />
      </ActionButton>
    ),
    secondaryAction:
      phase === "code" && onBack !== undefined ? (
        <QuietButton type="button" onClick={onBack} disabled={pending}>
          <ArrowLeft aria-hidden="true" />
          {t("Change email")}
        </QuietButton>
      ) : undefined,
    feedback: error === null ? undefined : <FormMessage>{error}</FormMessage>,
    children: <LoginFormFields phase={phase} form={form} onChange={onChange} />,
  };

  return surface === "card" ? (
    <AuthCard {...surfaceProps} />
  ) : (
    <ProductEntryAuthForm {...surfaceProps} />
  );
}

export function LoginCard(props: LoginFormProps) {
  return <LoginFormSurface {...props} surface="card" />;
}

export function LoginRailForm(props: LoginFormProps) {
  return <LoginFormSurface {...props} surface="rail" />;
}

export type LoginPageViewProps = LoginFormProps & {
  onBrandClick: () => void;
};

export function LoginPageView({ onBrandClick, ...loginProps }: LoginPageViewProps) {
  return (
    <TuttiHomepageLoginPage
      onBrandClick={onBrandClick}
      auth={<LoginRailForm {...loginProps} />}
      mobileAuth={<LoginCard {...loginProps} />}
    />
  );
}
