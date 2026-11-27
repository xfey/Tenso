import { useUiText } from "../failure-notice.js";
import type { ReactNode } from "react";
import { ProductChoiceCards } from "./choice-cards.js";
import { FeishuSetupNote } from "./feishu-setup-note.js";

export type LocalConsoleSurfaceSelectorProps = {
  value: "standalone" | "feishu";
  onValueChange: (value: "standalone" | "feishu") => void;
  disabled?: boolean;
  compact?: boolean;
  tuttiLogo?: ReactNode;
  feishuIcon?: ReactNode;
  guideHref?: string;
};

export function LocalConsoleSurfaceSelector(props: LocalConsoleSurfaceSelectorProps) {
  const t = useUiText();

  return (
    <>
      <ProductChoiceCards
        legend={props.compact ? t("Where will you work?") : t("Where will this project be used?")}
        presentation={props.compact ? "icons" : "cards"}
        value={props.value}
        onValueChange={props.onValueChange}
        disabled={props.disabled}
        compact={props.compact}
        options={[
          {
            value: "standalone",
            title: t("Tenso Workspace"),
            description: t("Collaborate in Tenso's own workspace"),
            icon: props.tuttiLogo,
          },
          {
            value: "feishu",
            title: t("Feishu"),
            description: t("Collaborate in your Feishu group"),
            icon: props.feishuIcon,
          },
        ]}
      />
      {props.value === "feishu" && props.guideHref ? (
        <FeishuSetupNote guideHref={props.guideHref} />
      ) : null}
    </>
  );
}
