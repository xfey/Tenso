import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  changeAccountProfile,
  readAccountProfile,
  readAccountInvitations,
  changeAccountInvitation,
} from "@tutti/api-client";
import { createIdempotencyKey, type RelayAccountRef } from "@tutti/shared/ids";
import type { AccountProfileChange, AccountInvitationChange } from "@tutti/shared/schemas/api";
import { apiOptions, queryKeys } from "./shared.js";
export const accountTransport = {
  baseUrl: apiOptions.relayBaseUrl,
  credentials: "include" as const,
};
export const profileKey = (account: string | null) =>
  ["relay", "account-profile", account] as const;
export const invitationKey = (account: string | null) =>
  ["relay", "account-invitations", account] as const;
export function useAccountProfile(account: RelayAccountRef | null) {
  const client = useQueryClient();
  const commands = useRef(
    new Map<
      string,
      { key: string; commandId: ReturnType<typeof createIdempotencyKey>; issuedAt: string }
    >(),
  );
  function command(kind: string, payload: unknown) {
    const key = JSON.stringify([account, payload]);
    const old = commands.current.get(kind);
    if (old?.key === key) return old;
    const next = { key, commandId: createIdempotencyKey(), issuedAt: new Date().toISOString() };
    commands.current.set(kind, next);
    return next;
  }
  const profile = useQuery({
    queryKey: profileKey(account),
    queryFn: ({ signal }) => readAccountProfile(accountTransport, signal),
    enabled: !!account,
    staleTime: 60_000,
  });
  const invitations = useQuery({
    queryKey: invitationKey(account),
    queryFn: ({ signal }) => readAccountInvitations(accountTransport, signal),
    enabled: !!account,
    staleTime: 30_000,
  });
  const change = useMutation({
    mutationFn: (payload: AccountProfileChange) =>
      changeAccountProfile(accountTransport, payload, command("profile", payload)),
    onSuccess: (data) => {
      client.setQueryData(profileKey(account), data);
      void client.invalidateQueries({ queryKey: queryKeys.me });
      void client.invalidateQueries({
        queryKey: queryKeys.relayRoot,
        predicate: (q) => q.queryKey.includes("presence") || q.queryKey.includes("access"),
      });
    },
    onError: () => {
      void profile.refetch();
    },
  });
  const invitation = useMutation({
    mutationFn: (payload: AccountInvitationChange) =>
      changeAccountInvitation(accountTransport, payload, command("invitation", payload)),
    onSettled: () => {
      void invitations.refetch();
      void client.invalidateQueries({ queryKey: queryKeys.accountProjects });
      void client.invalidateQueries({ queryKey: queryKeys.recentProjects });
    },
  });
  return { profile, invitations, change, invitation };
}
