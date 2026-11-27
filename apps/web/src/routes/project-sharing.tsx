import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createRelayApiClient, TuttiApiError } from "@tutti/api-client";
import {
  createIdempotencyKey,
  type RelayAccountRef,
  type RelayProjectRef,
} from "@tutti/shared/ids";
import type { ProjectInvitationChange } from "@tutti/shared/schemas/api";
import {
  ProjectInviteButton,
  ProjectShareDialog,
  TextButton,
  useFailureLocale,
  useUiText,
} from "@tutti/ui";
import { readableActionError } from "../action-errors.js";
import { apiOptions, queryKeys } from "./shared.js";

const Sharing = createContext<((project: RelayProjectRef, name?: string) => void) | null>(null);
export function ProjectInviteEntry({
  project,
  name,
  presentation = "button",
}: {
  project: RelayProjectRef;
  name?: string | undefined;
  presentation?: "button" | "icon" | "settings";
}) {
  const open = useContext(Sharing);
  return open ? (
    <ProjectInviteButton presentation={presentation} onClick={() => open(project, name)} />
  ) : null;
}
const createdKey = (account: string, project: string) =>
  `tenso.created-invite:${account}:${project}`;
export function markCreatedProjectInvite(account: string | undefined, project: string | undefined) {
  if (!account || !project) return;
  try {
    sessionStorage.setItem(createdKey(account, project), "1");
  } catch {
    /* Optional UI hint. */
  }
}
export function ProjectCreatedInvite({
  account,
  project,
}: {
  account: RelayAccountRef;
  project: RelayProjectRef;
}) {
  const t = useUiText();
  const open = useContext(Sharing);
  const [visible, setVisible] = useState(() => {
    try {
      return sessionStorage.getItem(createdKey(account, project)) === "1";
    } catch {
      return false;
    }
  });
  const dismiss = () => {
    setVisible(false);
    try {
      sessionStorage.removeItem(createdKey(account, project));
    } catch {
      /* Optional UI hint. */
    }
  };
  return visible && open ? (
    <div className="project-created-invite">
      <span>{t("Project ready")}</span>
      <div className="project-share-controls">
        <ProjectInviteButton
          onClick={() => {
            open(project);
            dismiss();
          }}
        />
        <TextButton onClick={dismiss}>{t("Dismiss")}</TextButton>
      </div>
    </div>
  ) : null;
}
export function ProjectSharingProvider({
  account,
  children,
}: {
  account: RelayAccountRef;
  children: ReactNode;
}) {
  const [selection, select] = useState<{
    project: RelayProjectRef;
    name?: string | undefined;
  } | null>(null);
  return (
    <Sharing.Provider value={(project, name) => select({ project, name })}>
      {children}
      {selection ? (
        <SharingDialog
          key={`${account}:${selection.project}`}
          account={account}
          project={selection.project}
          name={selection.name}
          close={() => select(null)}
        />
      ) : null}
    </Sharing.Provider>
  );
}
function SharingDialog({
  account,
  project,
  name,
  close,
}: {
  account: RelayAccountRef;
  project: RelayProjectRef;
  name?: string | undefined;
  close: () => void;
}) {
  const t = useUiText(),
    language = useFailureLocale(),
    cache = useQueryClient();
  const client = useMemo(() => createRelayApiClient({ baseUrl: apiOptions.relayBaseUrl }), []);
  const key = [...queryKeys.relayRoot, "invitations", account, project];
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string>(),
    [error, setError] = useState<string>();
  const pending = useRef(false);
  const uncertain = useRef<
    { payload: string; id: ReturnType<typeof createIdempotencyKey> } | undefined
  >(undefined);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      let data = await client.getProjectInvitations(project, signal);
      if (!data.link) {
        signal.throwIfAborted();
        await client.changeProjectInvitation(project, { action: "ensure_link" });
        data = await client.getProjectInvitations(project, signal);
      }
      return data;
    },
    refetchInterval: (q) =>
      q.state.data?.emails.some((r) => r.state === "queued") ? 3000 : 30_000,
    retry: false,
  });
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function change(payload: ProjectInvitationChange) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const serialized = JSON.stringify(payload);
    const commandId =
      uncertain.current?.payload === serialized ? uncertain.current.id : createIdempotencyKey();
    uncertain.current = { payload: serialized, id: commandId };
    try {
      const result = await client.changeProjectInvitation(project, payload, { commandId });
      uncertain.current = undefined;
      if (payload.action === "send_email") {
        setEmail("");
        setNotice(
          result.disposition.kind === "already_member" ? t("Already a project member") : undefined,
        );
      }
      await cache.invalidateQueries({ queryKey: key });
    } catch (cause) {
      if (cause instanceof TuttiApiError && cause.statusCode >= 400 && cause.statusCode < 500)
        uncertain.current = undefined;
      setError(readableActionError(cause, "settings"));
      await query.refetch();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const data = query.error ? undefined : query.data;
  return (
    <ProjectShareDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      projectName={data?.display_name ?? name ?? t("Project")}
      data={data}
      email={email}
      onEmailChange={setEmail}
      busy={busy || query.isFetching}
      copied={copied}
      notice={notice}
      error={error ?? (query.error ? readableActionError(query.error, "settings") : undefined)}
      onSend={(value) => void change({ action: "send_email", email: value.trim(), language })}
      onRevoke={(invitation_ref) => void change({ action: "revoke", invitation_ref })}
      onRetry={() => void query.refetch()}
      onCopy={() => {
        if (!data?.link) return;
        setError(undefined);
        void navigator.clipboard
          .writeText(data.link.url)
          .then(() => setCopied(true))
          .catch(() => setError(t("The browser could not copy the invite link.")));
      }}
    />
  );
}
