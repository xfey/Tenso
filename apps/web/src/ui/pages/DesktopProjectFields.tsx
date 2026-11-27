import { tuttiAvatarUrl, feishuMarkUrl } from "../brand-assets.js";
import { ProjectLocationFields, LocalConsoleSurfaceSelector } from "@tutti/ui";
import type { LocalConsolePageViewProps } from "./LocalConsolePageView.js";
import { TENSO_FEISHU_SETUP_GUIDE_URL } from "../support-center.js";

/** Display hint only; allocation, collisions and folder authority remain in the Host. */
function folderHint(name: string): string {
  let value = Array.from(name.normalize("NFKC").trim())
    .slice(0, 80)
    .join("")
    .replace(/[\p{Cc}<>:"/\\|?*]/gu, "-")
    .replace(/^[. ]+|[. ]+$/gu, "");
  while (new TextEncoder().encode(value).length > 200)
    value = Array.from(value).slice(0, -1).join("");
  return !value
    ? "project"
    : /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(value)
      ? `project-${value}`
      : value;
}

export function DesktopProjectFields({
  form,
  defaultProjectsDirectory = "~/Tenso",
  onChange,
  onChooseFolder,
  disabled,
}: Pick<
  LocalConsolePageViewProps,
  "form" | "defaultProjectsDirectory" | "onChange" | "onChooseFolder"
> & { disabled: boolean }) {
  const parent = form.parentDirectory || defaultProjectsDirectory;
  const path =
    form.folderMode === "existing"
      ? form.workspacePath
      : `${parent.replace(/\/$/u, "")}${form.displayName.trim() ? `/${folderHint(form.displayName)}` : ""}`;
  const home = defaultProjectsDirectory.endsWith("/Tenso")
    ? defaultProjectsDirectory.slice(0, -6)
    : null;
  const shownPath = home && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
  return (
    <ProjectLocationFields
      name={form.displayName}
      location={shownPath}
      existingFolder={form.folderMode === "existing"}
      disabled={disabled}
      autoFocus
      onNameChange={(displayName) => onChange({ displayName })}
      onChooseLocation={onChooseFolder}
      onToggleFolderMode={() =>
        onChange({ folderMode: form.folderMode === "new" ? "existing" : "new" })
      }
    >
      <LocalConsoleSurfaceSelector
        guideHref={TENSO_FEISHU_SETUP_GUIDE_URL}
        compact
        value={form.surface}
        disabled={disabled}
        onValueChange={(surface) => onChange({ surface })}
        tuttiLogo={<img src={tuttiAvatarUrl} alt="" />}
        feishuIcon={<img src={feishuMarkUrl} alt="" />}
      />
    </ProjectLocationFields>
  );
}
