import { Slot } from "@radix-ui/react-slot";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { cn } from "../utils/index.js";

export type ButtonVariant = "action" | "quiet" | "pill" | "icon" | "plain-icon" | "text";

const buttonClassByVariant: Record<ButtonVariant, string> = {
  action: "action-button",
  quiet: "quiet-button",
  pill: "pill-action",
  icon: "quiet-button icon-button",
  "plain-icon": "desktop-icon-button",
  text: "desktop-text-button",
};

export type ButtonProps = ComponentPropsWithoutRef<"button"> & {
  variant?: ButtonVariant;
  asChild?: boolean;
};

export function Button({
  variant = "quiet",
  asChild = false,
  className,
  children,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : "button";

  return (
    <Component className={cn(buttonClassByVariant[variant], className)} {...props}>
      {children}
    </Component>
  );
}

export type IconButtonProps = Omit<ButtonProps, "children" | "variant"> & {
  label: string;
  icon: ReactNode;
  appearance?: "default" | "plain";
};

export function IconButton({
  label,
  icon,
  className,
  appearance = "default",
  ...props
}: IconButtonProps) {
  return (
    <Button
      {...props}
      aria-label={label}
      title={props.title ?? label}
      variant={appearance === "plain" ? "plain-icon" : "icon"}
      className={className}
    >
      {icon}
    </Button>
  );
}

export function ActionButton(props: Omit<ButtonProps, "variant">) {
  return <Button {...props} variant="action" />;
}

export function QuietButton(props: Omit<ButtonProps, "variant">) {
  return <Button {...props} variant="quiet" />;
}

export function TextButton(props: Omit<ButtonProps, "variant">) {
  return <Button type="button" {...props} variant="text" />;
}

export function PillAction(props: Omit<ButtonProps, "variant">) {
  return <Button {...props} variant="pill" />;
}
