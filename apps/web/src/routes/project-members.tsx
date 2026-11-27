import { ProjectInviteEntry } from "./project-sharing.js";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createRelayApiClient, getMe } from "@tutti/api-client";
import type { RelayProjectRef } from "@tutti/shared/ids";
import type { ProjectAccessChange } from "@tutti/shared/schemas/api";
import {
  ActionFailureNotice,
  DesktopSettingsSection,
  LoadingLines,
  ProjectMembers,
  useUiText,
} from "@tutti/ui";
import { AccountAvatar } from "../ui/avatar.js";
import { actionFailureDetails } from "../action-errors.js";
import { apiOptions, navigate, queryKeys } from "./shared.js";

/** Account-side management must remain available without a running Host. */
export function ProjectMembersSection({
  relayProjectRef,
  embedded = false,
}: {
  relayProjectRef: RelayProjectRef;
  embedded?: boolean;
}) {
  const t = useUiText();
  const cache = useQueryClient();
  const me = useQuery({ queryKey: queryKeys.me, queryFn: () => getMe(apiOptions) });
  const client = useMemo(() => createRelayApiClient({ baseUrl: apiOptions.relayBaseUrl }), []);
  const [selection, select] = useState<ProjectAccessChange | null>(null);
  const access = useQuery({
    queryKey: queryKeys.projectAccess(relayProjectRef),
    queryFn: ({ signal }) => client.getProjectAccess(relayProjectRef, signal),
  });
  const change = useMutation({
    mutationFn: (payload: ProjectAccessChange) =>
      client.changeProjectAccess(relayProjectRef, payload),
    onSuccess: (_response, payload) => {
      select(null);
      void cache.invalidateQueries({ queryKey: queryKeys.relayRoot });
      if (payload.action === "leave") {
        cache.removeQueries({ queryKey: queryKeys.hostRoot(relayProjectRef) });
        navigate("/projects", { replace: true });
      }
    },
    onError: () => {
      select(null);
      void access.refetch();
    },
  });
  const wrap = (content: React.ReactNode) =>
    embedded ? (
      content
    ) : (
      <DesktopSettingsSection title={t("Members & collaboration")}>
        {content}
      </DesktopSettingsSection>
    );
  if (!access.data)
    return access.error
      ? wrap(<ActionFailureNotice {...actionFailureDetails(access.error, "settings")} />)
      : wrap(<LoadingLines count={2} aria-label={t("Loading…")} />);
  if (access.data.self.state !== "active")
    return wrap(
      <p>
        {access.data.self.state === "removed"
          ? t("You were removed from this project. Ask the owner to allow you to rejoin.")
          : t("You left this project. Accept a valid invitation to rejoin.")}
      </p>,
    );
  return (
    <ProjectMembers
      inviteAction={
        access.data.surface === "standalone" ? (
          <ProjectInviteEntry
            project={relayProjectRef}
            name={access.data.display_name}
            presentation="settings"
          />
        ) : null
      }
      memberAvatar={(member) => member.avatar ? <AccountAvatar avatar={member.avatar} label={member.display_name} /> : undefined}
      embedded={embedded}
      access={access.data}
      selfAvatar={
        me.data?.account?.account_ref === access.data.self.account_ref ? (
          <AccountAvatar avatar={me.data.account.avatar} label={access.data.self.display_name} />
        ) : undefined
      }
      selection={selection}
      pending={change.isPending}
      onSelect={(value) => {
        change.reset();
        select(value);
      }}
      onConfirm={() => {
        if (selection) change.mutate(selection);
      }}
      error={
        change.error ? (
          <ActionFailureNotice {...actionFailureDetails(change.error, "settings")} />
        ) : null
      }
    />
  );
}
