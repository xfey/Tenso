const JOIN_URL_REFRESH_GRACE_MS = 5 * 60 * 1000;

export type VisibleJoinUrlState = {
  join_url?: string;
  join_url_visibility?: "visible_once" | "not_recoverable";
  join_token_expires_at?: string;
};

export function readFreshVisibleJoinUrl(
  state: VisibleJoinUrlState,
  now = new Date(),
): string | undefined {
  if (state.join_url === undefined || state.join_url_visibility !== "visible_once") {
    return undefined;
  }
  if (state.join_token_expires_at === undefined) {
    return state.join_url;
  }

  const expiresAt = new Date(state.join_token_expires_at).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt - now.getTime() <= JOIN_URL_REFRESH_GRACE_MS) {
    return undefined;
  }

  return state.join_url;
}
