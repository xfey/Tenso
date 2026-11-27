import { useUiText } from "./failure-notice.js";
import { ChevronDown } from "lucide-react";

export type LanguagePreference = "system" | "en" | "zh-Hans";
export type LanguageSelection = {
  preference: LanguagePreference;
  onChange: (value: LanguagePreference) => void;
  showSystem?: boolean;
};

export function LanguageSelect({ preference, onChange, showSystem = true }: LanguageSelection) {
  const t = useUiText();
  return (
    <span className="language-select-control">
      <select
        className="language-select"
        aria-label={t("Language")}
        value={!showSystem && preference === "system" ? t.locale : preference}
        onChange={(event) => {
          const value = event.target.value;
          if ((showSystem && value === "system") || value === "en" || value === "zh-Hans")
            onChange(value);
        }}
      >
        {showSystem ? <option value="system">{t("System")}</option> : null}
        <option value="zh-Hans">简体中文</option>
        <option value="en">English</option>
      </select>
      <ChevronDown aria-hidden="true" />
    </span>
  );
}
