import { useUiText } from "../failure-notice.js";
import { ArrowLeft } from "lucide-react";
import { QuietButton } from "../button.js";

export type ProjectSupportingSection = "skills" | "timeline";

export function ProjectSupportingNavigation({
  activeSection,
  onSelect,
}: {
  activeSection?: ProjectSupportingSection;
  onSelect: (section: ProjectSupportingSection | undefined) => void;
}) {
  const t = useUiText();

  return (
    <nav className="project-supporting-navigation" aria-label={t("Project details")}>
      {activeSection === undefined ? (
        (["skills", "timeline"] as const).map((section) => (
          <QuietButton key={section} type="button" onClick={() => onSelect(section)}>
            {section === "skills" ? t("Skills") : t("Timeline")}
          </QuietButton>
        ))
      ) : (
        <QuietButton type="button" onClick={() => onSelect(undefined)}>
          <ArrowLeft aria-hidden="true" /> {t("Back to Project")}
        </QuietButton>
      )}
    </nav>
  );
}
