import { useUiText } from "../failure-notice.js";
import { MarkdownMessageContent } from "./messages.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { Check, Download, LoaderCircle, Sparkles, Trash2 } from "lucide-react";

import { cn } from "../../utils/index.js";
import { ActionButton, QuietButton } from "../button.js";
import { IconTile } from "../panel.js";
import { FileUploadAction } from "./file-upload-action.js";

export type SkillRow = {
  name: string;
  title?: string;
  description: string;
  shortDescription?: string;
  selected?: boolean;
  updatedLabel?: string;
  publisher?: string;
};

export type SkillDetail = {
  title: string;
  description?: string;
  updatedLabel?: string;
  skillMd?: string;
  unavailableReason?: string;
  publisher?: string;
  license?: string;
  requirements?: string;
  installationLabel?: string;
  updateAvailable?: boolean;
  updatePreview?: string;
  locallyModified?: boolean;
};

export type SkillsPanelProps = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  skills: SkillRow[];
  marketplace?: SkillRow[];
  detail?: SkillDetail;
  readOnly?: boolean;
  detailFeedback?: ReactNode;
  marketFeedback?: ReactNode;
  presentation?: "panel" | "content";
  uploadPending?: boolean;
  deletePending?: boolean;
  installPending?: boolean;
  actionsDisabled?: boolean;
  empty?: ReactNode;
  onSelectSkill?: (name: string) => void;
  onSelectMarketSkill?: (name: string) => void;
  onUploadSkill?: (file: globalThis.File) => void;
  onDeleteSkill?: (name: string) => void;
  onInstallSkill?: (name: string) => void;
  onUpdateSkill?: ((name: string) => void) | undefined;
  onCheckUpdates?: (() => void) | undefined;
};

function SkillCard({
  skill,
  installed,
  onSelect,
}: {
  skill: SkillRow;
  installed: boolean;
  onSelect?: ((name: string) => void) | undefined;
}) {
  const t = useUiText();

  return (
    <button
      className={cn("skill-card", skill.selected && "is-selected")}
      type="button"
      aria-label={t("Select {0} skill {1}", {
        "0": installed ? "installed" : "market",
        "1": skill.title ?? skill.name,
      })}
      aria-pressed={skill.selected === true}
      onClick={() => onSelect?.(skill.name)}
    >
      <span className="skill-card-top">
        <Sparkles aria-hidden="true" />
        {installed ? <Check className="skill-card-installed" aria-label={t("Installed")} /> : null}
      </span>
      <strong>{skill.title ?? skill.name}</strong>
      <span className="skill-card-description">{skill.shortDescription ?? skill.description}</span>
      {skill.publisher ? <small>{skill.publisher}</small> : null}
    </button>
  );
}

/** Shared project skill library. Data, selection, downloads and installation belong to the caller. */
export function SkillsPanel({
  skills,
  marketplace = [],
  detail,
  readOnly = false,
  detailFeedback,
  marketFeedback,
  presentation = "panel",
  uploadPending = false,
  deletePending = false,
  installPending = false,
  actionsDisabled = false,
  empty,
  onSelectSkill,
  onSelectMarketSkill,
  onUploadSkill,
  onDeleteSkill,
  onInstallSkill,
  onUpdateSkill,
  onCheckUpdates,
  className,
  ...props
}: SkillsPanelProps) {
  const t = useUiText();

  const selectedSkill = skills.find((skill) => skill.selected === true);
  const selectedMarketSkill = readOnly
    ? undefined
    : marketplace.find((skill) => skill.selected === true);
  const busy = uploadPending || deletePending || installPending;

  return (
    <section
      className={cn("panel skills-panel", presentation === "content" && "is-frameless", className)}
      aria-label={t("Skills")}
      {...props}
    >
      {presentation === "content" ? null : (
        <div className="panel-header">
          <div className="panel-title">
            <IconTile icon={<Sparkles aria-hidden="true" />} />
            <h3>{t("Skills")}</h3>
          </div>
          {readOnly ? null : (
            <div className="panel-actions">
              <FileUploadAction
                variant="quiet"
                className="reference-upload-button"
                label={t("Import ZIP")}
                pendingLabel={t("Importing")}
                pending={uploadPending}
                disabled={actionsDisabled || busy}
                accept=".zip,application/zip,application/x-zip-compressed"
                onFileUpload={onUploadSkill}
              />
            </div>
          )}
        </div>
      )}
      <div className="skills-board">
        <div className="skills-browse">
          <section className="skills-section" aria-label={t("Installed skills")}>
            <div className="skill-section-heading">
              <h3>{t("Installed")}</h3>
              {onCheckUpdates ? (
                <QuietButton disabled={busy || actionsDisabled} onClick={onCheckUpdates}>
                  {t("Check for updates")}
                </QuietButton>
              ) : null}
            </div>
            {skills.length === 0 ? (
              <div className="skills-empty">{empty ?? t("No skills installed")}</div>
            ) : (
              <div className="skills-card-grid">
                {skills.map((skill) => (
                  <SkillCard key={skill.name} skill={skill} installed onSelect={onSelectSkill} />
                ))}
              </div>
            )}
          </section>
          {readOnly ? null : (
            <section className="skills-section" aria-label={t("Skill marketplace")}>
              <h3>{t("Discover")}</h3>
              {marketFeedback}
              <div className="skills-card-grid">
                {marketplace.map((skill) => (
                  <SkillCard
                    key={skill.name}
                    skill={skill}
                    installed={false}
                    onSelect={onSelectMarketSkill}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
        <aside className="skill-detail" aria-label={t("Selected skill content")}>
          {detail === undefined ? (
            <div className="skills-detail-empty">{t("Select a skill")}</div>
          ) : (
            <>
              <div className="skill-detail-title">
                <Sparkles className="skill-detail-icon" aria-hidden="true" />
                <h3>{detail.title}</h3>
                {detail.description ? <p>{detail.description}</p> : null}
              </div>
              {detail.publisher || detail.license ? (
                <p className="skill-detail-meta">
                  {[detail.publisher, detail.license].filter(Boolean).join(" · ")}
                </p>
              ) : null}
              {detail.installationLabel ? (
                <p className="skill-detail-meta">
                  {detail.installationLabel}
                  {detail.locallyModified ? ` · ${t("Modified locally")}` : ""}
                </p>
              ) : null}
              {detail.requirements ? (
                <p className="skill-detail-requirements">{detail.requirements}</p>
              ) : null}
              {readOnly ? null : (
                <div className="skill-detail-actions">
                  {selectedMarketSkill && onInstallSkill ? (
                    <ActionButton
                      type="button"
                      disabled={busy || actionsDisabled}
                      aria-busy={installPending}
                      onClick={() => onInstallSkill(selectedMarketSkill.name)}
                    >
                      {installPending ? (
                        <LoaderCircle className="is-spinning" aria-hidden="true" />
                      ) : (
                        <Download aria-hidden="true" />
                      )}
                      {installPending ? t("Installing") : t("Install")}
                    </ActionButton>
                  ) : null}
                  {selectedSkill && detail.updateAvailable && onUpdateSkill ? (
                    <ActionButton
                      disabled={busy || actionsDisabled || detail.locallyModified}
                      onClick={() => onUpdateSkill(selectedSkill.name)}
                    >
                      {installPending ? t("Updating…") : t("Update")}
                    </ActionButton>
                  ) : null}
                  {selectedSkill && onDeleteSkill ? (
                    <QuietButton
                      className="skill-delete-button"
                      type="button"
                      disabled={busy || actionsDisabled}
                      aria-busy={deletePending}
                      onClick={() => onDeleteSkill(selectedSkill.name)}
                    >
                      <Trash2 aria-hidden="true" />
                      {deletePending ? t("Removing") : t("Remove")}
                    </QuietButton>
                  ) : null}
                </div>
              )}
              {detailFeedback}
              <div className="skill-detail-content">
                {detail.updatePreview ? (
                  <details className="skill-instructions">
                    <summary>{t("Updated instructions")}</summary>
                    <MarkdownMessageContent document>{detail.updatePreview}</MarkdownMessageContent>
                  </details>
                ) : null}
                {detail.skillMd !== undefined ? (
                  <details className="skill-instructions">
                    <summary>{t("Instructions")}</summary>
                    <MarkdownMessageContent
                      document
                      aria-label={t("Skill markdown for {0}", { "0": detail.title })}
                    >
                      {detail.skillMd}
                    </MarkdownMessageContent>
                  </details>
                ) : detail.unavailableReason ? (
                  <p>{detail.unavailableReason}</p>
                ) : null}
              </div>
            </>
          )}
        </aside>
      </div>
    </section>
  );
}
