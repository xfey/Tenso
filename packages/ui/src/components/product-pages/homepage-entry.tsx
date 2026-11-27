import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../../utils/index.js";

export type HomepageEntryLayoutProps = ComponentPropsWithoutRef<"section"> & {
  brand: ReactNode;
  visual: ReactNode;
  auth: ReactNode;
  mobileAuth: ReactNode;
  footer?: ReactNode;
  actions?: ReactNode;
};

export function HomepageEntryLayout({
  brand,
  visual,
  auth,
  mobileAuth,
  footer,
  actions,
  className,
  ...props
}: HomepageEntryLayoutProps) {
  const t = useUiText();

  return (
    <section className={cn("homepage-entry", className)} {...props}>
      <div className="homepage-entry-desktop">
        <section className="homepage-entry-visual-column" aria-label={t("Tenso product preview")}>
          <div className="homepage-entry-brand">
            {brand}
            <div className="homepage-entry-actions">{actions}</div>
          </div>
          <div className="homepage-entry-visual">{visual}</div>
        </section>
        <aside className="homepage-entry-auth-rail" aria-label={t("Sign in to Tenso")}>
          <div className="homepage-entry-auth-content">{auth}</div>
          {footer === undefined ? null : (
            <div className="homepage-entry-auth-footnote">{footer}</div>
          )}
        </aside>
      </div>
      <section className="homepage-entry-mobile" aria-label={t("Sign in to Tenso")}>
        <div className="product-appbar">
          {brand}
          <div className="homepage-entry-actions">{actions}</div>
        </div>
        <div className="auth-shell">{mobileAuth}</div>
        {footer === undefined ? null : (
          <div className="homepage-entry-mobile-footnote">{footer}</div>
        )}
      </section>
    </section>
  );
}

export type ProductEntryFootnoteProps = ComponentPropsWithoutRef<"p">;

export function ProductEntryFootnote({ className, ...props }: ProductEntryFootnoteProps) {
  return <p className={cn("product-entry-footnote", className)} {...props} />;
}

export type ProductEntryAuthFormProps = Omit<
  ComponentPropsWithoutRef<"form">,
  "action" | "title"
> & {
  title: ReactNode;
  description: ReactNode;
  children: ReactNode;
  action: ReactNode;
  feedback?: ReactNode;
  secondaryAction?: ReactNode;
};

export function ProductEntryAuthForm({
  title,
  description,
  children,
  action,
  feedback,
  secondaryAction,
  className,
  ...props
}: ProductEntryAuthFormProps) {
  return (
    <form className={cn("product-entry-auth-form", className)} {...props}>
      <header className="product-entry-auth-header">
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </header>
      <div className="product-entry-auth-body">{children}</div>
      {secondaryAction === undefined ? null : (
        <div className="product-entry-auth-secondary">{secondaryAction}</div>
      )}
      {feedback === undefined ? null : (
        <div className="product-entry-auth-feedback">{feedback}</div>
      )}
      <footer className="product-entry-auth-footer">{action}</footer>
    </form>
  );
}
