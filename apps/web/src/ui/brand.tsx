import { useUiText } from "@tutti/ui";
import { BrandButton, BrandLogo } from "@tutti/ui";

import { tuttiLogoUrl } from "./brand-assets.js";

export function TuttiBrandMark({ onClick }: { onClick?: () => void }) {
  const t = useUiText();

  const logo = <BrandLogo src={tuttiLogoUrl} label="Tenso" />;
  if (onClick === undefined) {
    return logo;
  }

  return <BrandButton logo={logo} label={t("Tenso Project Center")} onClick={onClick} />;
}

export function TuttiProductBrand({ onClick, label }: { onClick?: () => void; label?: string }) {
  return (
    <BrandButton
      logo={<BrandLogo src={tuttiLogoUrl} className="tutti-logo" />}
      {...(label === undefined ? {} : { label })}
      onClick={onClick}
    />
  );
}
