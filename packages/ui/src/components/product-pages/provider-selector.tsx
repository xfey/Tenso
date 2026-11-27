import { useUiText } from "../failure-notice.js";
import type { ReactNode } from "react";
import { ProductChoiceCards } from "./choice-cards.js";

export function LocalConsoleProviderSelector(props: {
  value: "managed" | "byok";
  onValueChange: (value: "managed" | "byok") => void;
  tuttiLogo: ReactNode;
  customIcon: ReactNode;
  creditNote?: ReactNode;
  disabled?: boolean;
  compact?: boolean;
  customDisabled?: boolean;
}) {
  const t = useUiText();

  const options = [
    {
      value: "managed" as const,
      title: t("Tenso credit"),
      description: t("Use Tenso credit for this project"),
      icon: props.tuttiLogo,
      note: props.creditNote,
    },
    {
      value: "byok" as const,
      title: t("Custom endpoint"),
      description: t("Use your own API key and model"),
      icon: props.customIcon,
      disabled: props.customDisabled,
    },
  ];
  return (
    <ProductChoiceCards
      legend={t("Model access")}
      presentation={props.compact ? "segments" : "cards"}
      value={props.value}
      onValueChange={props.onValueChange}
      disabled={props.disabled}
      compact={props.compact}
      options={options}
    />
  );
}
