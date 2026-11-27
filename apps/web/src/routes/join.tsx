import { useUiText } from "@tutti/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { RelayProjectRef } from "@tutti/shared/ids";
import { acceptJoin, getJoinEntry, openProject, workspacePath, logout } from "@tutti/api-client";

import { DocumentTitle } from "../document-title.js";
import { hostStatusLabel } from "../ui/mappers/index.js";
import { JoinPageView } from "../ui/pages/index.js";
import {
  apiOptions,
  invalidateEntryQueries,
  navigate,
  navigateToOpenUrl,
  queryKeys,
  readableError,
  useLoginController,
  useProfileCompletionController,
  useRelayEvents,
} from "./shared.js";
import { markWorkspaceOnboardingPending } from "./workspace-onboarding.js";

export function JoinPage({ joinToken }: { joinToken: string }) {
  const t = useUiText();

  const queryClientRef = useQueryClient();
  const joinQuery = useQuery({
    queryKey: queryKeys.join(joinToken),
    queryFn: () => getJoinEntry(apiOptions, joinToken),
  });
  const loginController = useLoginController(() => {
    void joinQuery.refetch();
  });
  const profileController = useProfileCompletionController(() => {
    void joinQuery.refetch();
  });
  const acceptMutation = useMutation({
    mutationFn: () => acceptJoin(apiOptions, joinToken),
    onSuccess: (response) => {
      invalidateEntryQueries(queryClientRef);
      void queryClientRef.invalidateQueries({ queryKey: queryKeys.join(joinToken) });
      if (response.disposition.kind === "joined" && response.result !== undefined) {
        markWorkspaceOnboardingPending(
          response.result.account.account_ref,
          response.result.relay_project.relay_project_ref,
        );
      }
      if (response.result?.relay_project.host_status === "online") {
        navigate(workspacePath(response.result.relay_project.relay_project_ref));
      }
    },
  });
  const openMutation = useMutation({
    mutationFn: (relayProjectRef: RelayProjectRef) => openProject(apiOptions, relayProjectRef),
    onSuccess: (response) => {
      invalidateEntryQueries(queryClientRef);
      if (response.disposition.kind === "opened" && response.result?.open_url !== undefined) {
        navigateToOpenUrl(response.result.open_url);
      }
    },
  });
  const switchAccount = useMutation({
    mutationFn: () => logout(apiOptions),
    onSuccess: () => {
      // Stay on this invitation and start with the signed-out account authority.
      window.location.reload();
    },
  });
  const entry = joinQuery.data;
  useRelayEvents(entry?.account !== undefined);
  const projectName = entry?.relay_project?.display_name ?? t("Project");
  const hostStatus = entry?.relay_project?.host_status ?? "unknown";
  const profileRequired =
    entry?.account?.profile_complete === false && entry.next.kind !== "email_mismatch";
  const nextKind = profileRequired
    ? "login_required"
    : joinQuery.isLoading
      ? "loading"
      : joinQuery.error !== null
        ? "error"
        : (entry?.next.kind ?? "invalid_or_expired");

  return (
    <>
      <DocumentTitle
        route={{ kind: "join", joinToken }}
        projectDisplayName={entry?.relay_project?.display_name ?? null}
      />
      <JoinPageView
        projectName={projectName}
        description={
          nextKind === "invalid_or_expired"
            ? t("This invite can no longer be used.")
            : t("You have been invited to join {0}.", { "0": projectName })
        }
        hostLabel={hostStatusLabel(hostStatus, t)}
        hostOnline={hostStatus === "online"}
        nextKind={nextKind}
        accountLabel={entry?.account?.display_name ?? null}
        membershipLabel={entry?.membership?.label ?? null}
        actionPending={
          acceptMutation.isPending || openMutation.isPending || switchAccount.isPending
        }
        error={
          switchAccount.error
            ? readableError(switchAccount.error)
            : joinQuery.error !== null
              ? readableError(joinQuery.error)
              : acceptMutation.error !== null
                ? readableError(acceptMutation.error)
                : openMutation.error === null
                  ? null
                  : readableError(openMutation.error)
        }
        onBrandClick={() => navigate("/")}
        onRetry={() => void joinQuery.refetch()}
        onSwitchAccount={() => switchAccount.mutate()}
        onAccept={() => acceptMutation.mutate()}
        onOpen={() => {
          if (entry?.next.kind === "open_workspace") {
            openMutation.mutate(entry.next.relay_project_ref);
          }
        }}
        {...(nextKind === "login_required"
          ? { loginForm: profileRequired ? profileController : loginController }
          : {})}
      />
    </>
  );
}
