import { useUiText } from "../failure-notice.js";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { QuietButton } from "../button.js";
import { ProjectListStatusIcon, type ProjectListStatus } from "./project-status-icon.js";

export function ProductAccountActions(props: {
  name: string;
  credit: ReactNode;
  disabled?: boolean;
  onCredit: () => void;
  onAccount: () => void;
}) {
  const t = useUiText();

  return (
    <div className="product-account-actions" aria-label={t("Account actions")}>
      <QuietButton
        type="button"
        disabled={props.disabled}
        onClick={props.onCredit}
        aria-label={t("View credits")}
      >
        {props.credit}
      </QuietButton>
      <QuietButton
        type="button"
        disabled={props.disabled}
        onClick={props.onAccount}
        aria-label={t("Account settings")}
      >
        <span className="product-account-name">{props.name}</span>
        <ChevronDown aria-hidden="true" />
      </QuietButton>
    </div>
  );
}

export function ProjectOverviewRow(props: {
  title: string;
  surface: string;
  role: string;
  status: ProjectListStatus;
  canOpen: boolean;
  pending?: boolean;
  onOpen: () => void;
  onDetails: () => void;
}) {
  const t = useUiText();

  return (
    <li className="project-list-item">
      <div className="project-overview-row">
        <ProjectListStatusIcon status={props.status} />
        <button
          type="button"
          className="project-overview-identity"
          onClick={props.onDetails}
          aria-label={t("Details for {0}", { "0": props.title })}
        >
          <strong>{props.title}</strong>
          <small>
            {props.surface} · {props.role}
          </small>
        </button>
        <div className="project-overview-actions">
          {props.canOpen ? (
            <QuietButton
              type="button"
              disabled={props.pending}
              onClick={props.onOpen}
              aria-label={t("Open {0}", { "0": props.title })}
            >
              {t("Open")}
            </QuietButton>
          ) : null}
          <QuietButton
            type="button"
            onClick={props.onDetails}
            aria-label={t("Manage {0}", { "0": props.title })}
          >
            {t("Details")}
          </QuietButton>
        </div>
      </div>
    </li>
  );
}
