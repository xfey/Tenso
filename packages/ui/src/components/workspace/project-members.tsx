import type { ReactNode } from "react";
import type { ProjectAccess, ProjectAccessChange } from "@tutti/shared/schemas/api";
import { createAccountAvatarInitials } from "@tutti/shared/domain";
import { useUiText } from "../failure-notice.js";
import { Avatar } from "../avatar.js";
import {
  DesktopSettingsSection,
  DesktopSettingRow,
  DesktopSettingAction,
  DesktopSettingInlineAction,
  DesktopSettingsDisclosure,
} from "../product-pages/desktop-content.js";
import { LocalConsoleInlineActions } from "../product-pages/index.js";
import { ActionButton, QuietButton } from "../button.js";

/** Identity metadata stays beside the name, leaving the trailing column for actions. */
export function ProjectMemberIdentity(props: {
  displayName: string;
  isSelf?: boolean | undefined;
  isOwner?: boolean | undefined;
  avatar?: ReactNode;
}) {
  const t = useUiText();
  return (
    <div className="project-member-identity">
      {props.avatar ?? (
        <Avatar
          label={props.displayName}
          initials={createAccountAvatarInitials(props.displayName)}
        />
      )}
      <span className="project-member-name" title={props.displayName}>
        {props.displayName}
      </span>
      {props.isSelf || props.isOwner ? (
        <span className="project-member-details">
          {props.isSelf ? t("({0})", { "0": t("You") }) : null}
          {props.isOwner ? t("({0})", { "0": t("Owner") }) : null}
        </span>
      ) : null}
    </div>
  );
}

/** Relay owns access; this shared view holds no membership state or transport. */
export function ProjectMembers(props: {
  embedded?: boolean;
  access: ProjectAccess;
  selection: ProjectAccessChange | null;
  pending: boolean;
  error?: ReactNode;
  inviteAction?: ReactNode;
  selfAvatar?: ReactNode;
  memberAvatar?: (member: ProjectAccess["self"]) => ReactNode;
  onSelect: (selection: ProjectAccessChange | null) => void;
  onConfirm: () => void;
}) {
  const t = useUiText();
  const { access, selection } = props;
  if (access.surface !== "standalone") return null;
  const action = selection?.action;
  const label =
    action === "leave"
      ? t("Leave project")
      : action === "allow_rejoin"
        ? t("Allow rejoining")
        : t("Remove member");
  const select = (member: ProjectAccess["self"], action: ProjectAccessChange["action"]) =>
    props.onSelect({ action, account_ref: member.account_ref, expected_version: member.version });
  const memberIdentity = (member: ProjectAccess["self"]) => (
    <ProjectMemberIdentity
      displayName={member.display_name}
      isSelf={member.account_ref === access.self.account_ref}
      isOwner={member.role === "owner"}
      avatar={props.memberAvatar?.(member) ?? (member.account_ref === access.self.account_ref ? props.selfAvatar : undefined)}
    />
  );
  const content = (
    <>
      {props.inviteAction}
      <DesktopSettingRow label={t("Members")}>
        <ul className="project-members-list" aria-label={t("Members")}>
          {access.members.map((member) => (
            <li className="project-member" key={member.account_ref}>
              {memberIdentity(member)}
              {member.role !== "owner" && access.self.role === "owner" ? (
                <DesktopSettingInlineAction
                  disabled={props.pending}
                  onClick={() => select(member, "remove")}
                >
                  {t("Remove")}
                </DesktopSettingInlineAction>
              ) : null}
            </li>
          ))}
        </ul>
      </DesktopSettingRow>
      {access.self.role === "member" && access.self.state === "active" ? (
        <DesktopSettingAction
          label={t("Project membership")}
          hint={t("Leave project")}
          disabled={props.pending}
          onClick={() => select(access.self, "leave")}
        />
      ) : null}
      {access.self.role === "owner" && access.removed_members.length ? (
        <DesktopSettingsDisclosure title={t("Removed members")}>
          <div className="project-members-removed">
            <ul className="project-members-list" aria-label={t("Removed members")}>
              {access.removed_members.map((member) => (
                <li className="project-member" key={member.account_ref}>
                  {memberIdentity(member)}
                  <DesktopSettingInlineAction
                    disabled={props.pending}
                    onClick={() => select(member, "allow_rejoin")}
                  >
                    {t("Allow rejoining")}
                  </DesktopSettingInlineAction>
                </li>
              ))}
            </ul>
          </div>
        </DesktopSettingsDisclosure>
      ) : null}
      {selection ? (
        <section aria-label={label} className="desktop-access-confirmation">
          <p>
            {action === "leave"
              ? t("Your access will end. Files and history stay in the project.")
              : action === "remove"
                ? t("Their access will end. They cannot rejoin until you allow it.")
                : t("They can accept a valid invitation again. Previous sessions stay signed out.")}
          </p>
          {props.error}
          <LocalConsoleInlineActions>
            <QuietButton
              type="button"
              disabled={props.pending}
              onClick={() => props.onSelect(null)}
            >
              {t("Cancel")}
            </QuietButton>
            <ActionButton type="button" disabled={props.pending} onClick={props.onConfirm}>
              {props.pending ? t("Updating…") : label}
            </ActionButton>
          </LocalConsoleInlineActions>
        </section>
      ) : (
        props.error
      )}
    </>
  );
  return props.embedded ? (
    content
  ) : (
    <DesktopSettingsSection title={t("Members & collaboration")}>{content}</DesktopSettingsSection>
  );
}
