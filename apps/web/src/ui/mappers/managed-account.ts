import { formatCredits } from "@tutti/shared/utils";
import type { ManagedAccountOverview, ManagedAccountUsage } from "@tutti/api-client";

type Delegation = ManagedAccountOverview["delegations"][number];

export type AccountRevocationTarget = {
  kind: "grant" | "installation" | "session";
  ref: string;
  label: string;
};

// A grant can have several installation delegations. Group the projection, not
// the authority: revoke still targets the exact server-issued grant/installation.
export function managedAccountGroups(rows: Delegation[]) {
  const groupBy = (key: "grant_ref" | "installation_ref") => {
    const groups = new Map<string, Delegation[]>();
    for (const row of rows) groups.set(row[key], [...(groups.get(row[key]) ?? []), row]);
    return [...groups.entries()].map(([ref, entries]) => ({
      ref,
      entries,
      representative: entries.find((entry) => entry.state === "active") ?? entries[0]!,
      active: entries.some((entry) => entry.state === "active"),
      revocationPending: entries.some((entry) => entry.downstream_keys === "pending"),
      revoked: entries.every((entry) => entry.downstream_keys === "confirmed"),
    }));
  };
  return { projects: groupBy("grant_ref"), computers: groupBy("installation_ref") };
}

export function creditBalanceText(usage: ManagedAccountUsage, locale: string): string {
  if (usage.state !== "ready") return "";
  return usage.credits
    ? formatCredits(usage.credits.remaining_microcredits, locale)
    : usage.remaining.toLocaleString(locale);
}

export function creditUsageGroups(usage: ManagedAccountUsage, locale: string) {
  if (usage.state !== "ready" || !usage.credits) return [];
  const groups = new Map<
    string,
    { projectRef: string | null; date: string; microcredits: bigint }
  >();
  for (const row of usage.credits.recent) {
    const date = new Date(row.occurred_at).toLocaleDateString(locale);
    const key = `${row.project_ref ?? "unknown"}:${date}`;
    const group = groups.get(key) ?? { projectRef: row.project_ref, date, microcredits: 0n };
    group.microcredits += BigInt(row.microcredits);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    amount: formatCredits(group.microcredits, locale),
  }));
}
