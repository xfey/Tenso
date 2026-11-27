import { useUiText } from "@tutti/ui";
import {
  LocalConsoleFieldGroup,
  ProductAccessRow,
  ProductDisclosure,
  QuietButton,
  DesktopSettingRow,
  DesktopSettingsDisclosure,
  DesktopSettingInlineAction,
} from "@tutti/ui";
import type { ManagedAccountOverview } from "@tutti/api-client";
import { managedAccountGroups, type AccountRevocationTarget } from "../mappers/managed-account.js";
import { formatDate } from "../mappers/format.js";

type AccessGroup = ReturnType<typeof managedAccountGroups>["projects"][number];
type AccessProps = {
  pending: boolean;
  onSelect: (target: AccountRevocationTarget) => void;
};

function AccessStatus({ group }: { group: AccessGroup }) {
  const t = useUiText();

  if (!group.active) return <small>{group.revoked ? t("Disabled") : t("Disabling…")}</small>;
  return (
    <small>
      {group.revocationPending
        ? t("Enabled · previous access is still being disabled")
        : t("Enabled")}
    </small>
  );
}

export function ProjectCreditAccess(
  props: AccessProps & {
    groups: AccessGroup[];
    compact?: boolean;
    onRestore?: (() => void) | undefined;
    restoring?: boolean;
  },
) {
  const t = useUiText();

  const row = (group: AccessGroup) => (
    <ProductAccessRow
      key={group.ref}
      title={t("Authorized {0}", { "0": formatDate(group.representative.created_at, t) })}
      action={
        group.active ? (
          <QuietButton
            type="button"
            disabled={props.pending}
            onClick={() =>
              props.onSelect({
                kind: "grant",
                ref: group.ref,
                label: group.representative.project_name,
              })
            }
          >
            {t("Disable Tenso credit")}
          </QuietButton>
        ) : undefined
      }
    >
      <AccessStatus group={group} />
    </ProductAccessRow>
  );
  const active = props.groups.filter((group) => group.active);
  const previous = props.groups.filter((group) => !group.active);
  if (props.compact)
    return (
      <>
        {active.map((group) => (
          <DesktopSettingRow key={group.ref} label={t("Your authorization")}>
            <div className="desktop-setting-controls">
              <AccessStatus group={group} />
              <DesktopSettingInlineAction
                disabled={props.pending}
                onClick={() =>
                  props.onSelect({
                    kind: "grant",
                    ref: group.ref,
                    label: group.representative.project_name,
                  })
                }
              >
                {t("Disable Tenso credit")}
              </DesktopSettingInlineAction>
            </div>
          </DesktopSettingRow>
        ))}
        {active.length === 0 && previous.length > 0 ? (
          <DesktopSettingRow label={t("Your authorization")}>
            <div className="desktop-setting-controls">
              <small>
                {props.restoring
                  ? t("Restoring…")
                  : previous.some((group) => !group.revoked)
                    ? t("Disabling…")
                    : t("Disabled")}
              </small>
              {props.onRestore ? (
                <DesktopSettingInlineAction
                  disabled={
                    props.pending || props.restoring || previous.some((group) => !group.revoked)
                  }
                  onClick={props.onRestore}
                >
                  {t("Restore authorization")}
                </DesktopSettingInlineAction>
              ) : null}
            </div>
          </DesktopSettingRow>
        ) : null}
        {previous.length > 0 ? (
          <DesktopSettingsDisclosure title={t("Previous authorizations")}>
            {previous.map((group) => (
              <DesktopSettingRow
                key={group.ref}
                label={formatDate(group.representative.created_at, t)}
              >
                <AccessStatus group={group} />
              </DesktopSettingRow>
            ))}
          </DesktopSettingsDisclosure>
        ) : null}
      </>
    );
  return (
    <LocalConsoleFieldGroup title={t("Tenso credit")}>
      {props.groups.length === 0 ? (
        <p>{t("No Tenso credit access is recorded for your account.")}</p>
      ) : null}
      {active.map(row)}
      {active.length === 0 && previous.length > 0 ? (
        <small>{previous.some((group) => !group.revoked) ? t("Disabling…") : t("Disabled")}</small>
      ) : null}
      {previous.length > 0 ? (
        <ProductDisclosure title={t("Previous authorizations")}>
          {previous.map(row)}
        </ProductDisclosure>
      ) : null}
    </LocalConsoleFieldGroup>
  );
}

export function AccountSecurityView(props: AccessProps & { overview: ManagedAccountOverview }) {
  const t = useUiText();

  const groups = managedAccountGroups(props.overview.delegations);
  return (
    <>
      <LocalConsoleFieldGroup title={t("Computers")}>
        {groups.computers.length === 0 ? (
          <p>{t("No authorized computers.")}</p>
        ) : (
          groups.computers.map((group) => (
            <ProductAccessRow
              key={group.ref}
              title={t("Computer …{0}", { "0": group.ref.slice(-8) })}
              description={`${new Set(group.entries.map((row) => row.relay_project_ref)).size} project(s)`}
              action={
                group.active ? (
                  <QuietButton
                    type="button"
                    disabled={props.pending}
                    onClick={() =>
                      props.onSelect({ kind: "installation", ref: group.ref, label: "computer" })
                    }
                  >
                    {t("Disable Tenso credit")}
                  </QuietButton>
                ) : undefined
              }
            >
              <AccessStatus group={group} />
            </ProductAccessRow>
          ))
        )}
      </LocalConsoleFieldGroup>
      <LocalConsoleFieldGroup title={t("Browsers")}>
        {props.overview.sessions.map((row) => (
          <ProductAccessRow
            key={row.session_ref}
            title={row.current ? t("This browser") : t("Other browser")}
            description={t("Signed in {0}", { "0": formatDate(row.created_at, t) })}
            action={
              !row.current ? (
                <QuietButton
                  type="button"
                  disabled={props.pending}
                  onClick={() =>
                    props.onSelect({ kind: "session", ref: row.session_ref, label: "browser" })
                  }
                >
                  {t("Sign out")}
                </QuietButton>
              ) : undefined
            }
          />
        ))}
      </LocalConsoleFieldGroup>
    </>
  );
}
