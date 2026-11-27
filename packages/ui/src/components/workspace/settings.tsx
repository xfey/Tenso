import { useUiText } from "../failure-notice.js";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { Settings2 } from "lucide-react";

import { cn } from "../../utils/index.js";
import { IconTile } from "../panel.js";
import { StatusTag, type StatusTone } from "../status.js";
import {
  DesktopSettingsSection,
  DesktopSettingRow,
  DesktopSettingsContent,
} from "../product-pages/desktop-content.js";

export type SettingsSheetRow = {
  label: string;
  value?: ReactNode;
  plain?: boolean;
};

export type SettingsSheetSection = {
  id: string;
  title: string;
  rows: SettingsSheetRow[];
  beforeRows?: ReactNode;
  content?: ReactNode;
};

export type SettingsSheetStatus = {
  label: string;
  tone: StatusTone;
};

export type SettingsSheetProps = ComponentPropsWithoutRef<"section"> & {
  sections: SettingsSheetSection[];
  statuses?: SettingsSheetStatus[];
  frameless?: boolean;
  presentation?: "sheet" | "plain";
};

export function SettingsSheet({
  sections,
  children,
  statuses = [],
  frameless = false,
  presentation = "sheet",
  className,
  ...props
}: SettingsSheetProps) {
  const t = useUiText();

  if (presentation === "plain")
    return (
      <DesktopSettingsContent
        className={cn("settings-sheet is-plain", className)}
        aria-label={t("Project settings")}
        {...props}
      >
        {sections.map((section) => (
          <DesktopSettingsSection id={section.id} title={section.title} key={section.id}>
            {section.beforeRows}
            {section.rows.map((row) => (
              <DesktopSettingRow label={<span>{row.label}</span>} key={row.label}>
                <div className="desktop-setting-value">{row.value}</div>
              </DesktopSettingRow>
            ))}
            {section.content}
          </DesktopSettingsSection>
        ))}
        {children}
      </DesktopSettingsContent>
    );
  return (
    <section
      className={cn("settings-sheet", className)}
      aria-labelledby={frameless ? undefined : "settings-title"}
      aria-label={frameless ? t("Project settings") : undefined}
      {...props}
    >
      {frameless ? null : (
        <header className="settings-sheet-head">
          <div className="panel-title">
            <IconTile icon={<Settings2 aria-hidden="true" />} />
            <h3 id="settings-title">{t("Settings")}</h3>
          </div>
          {statuses.length === 0 ? null : (
            <div className="panel-actions">
              {statuses.map((status) => (
                <StatusTag className="task-tag" tone={status.tone} key={status.label}>
                  {status.label}
                </StatusTag>
              ))}
            </div>
          )}
        </header>
      )}
      {sections.map((section) => (
        <section
          className="settings-section"
          id={section.id}
          aria-label={section.title}
          key={section.id}
        >
          <div className="settings-section-title">
            <h4>{section.title}</h4>
          </div>
          <div className="settings-section-body">
            {section.beforeRows}
            {section.rows.map((row) => (
              <div className="settings-row" key={row.label}>
                <span className="field-label">{row.label}</span>
                {row.value === undefined ? (
                  <span />
                ) : row.plain === true ? (
                  <div className="settings-row-value">{row.value}</div>
                ) : (
                  <strong>{row.value}</strong>
                )}
              </div>
            ))}
            {section.content}
          </div>
        </section>
      ))}
      {children}
    </section>
  );
}
