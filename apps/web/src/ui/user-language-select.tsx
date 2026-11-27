import { LanguageSelect } from "@tutti/ui";
import { useUserLanguage } from "../user-language.js";

/** Personal presentation only; project and model language never enter this control. */
export function UserLanguageSelect({ showSystem = true }: { showSystem?: boolean }) {
  const { preference, setLanguage } = useUserLanguage();
  return <LanguageSelect preference={preference} onChange={setLanguage} showSystem={showSystem} />;
}
