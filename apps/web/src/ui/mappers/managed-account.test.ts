import { describe, expect, it } from "vitest";
import type { ManagedAccountOverview, ManagedAccountUsage } from "@tutti/api-client";
import { createPrefixedId, ID_PREFIXES } from "@tutti/shared/ids";
import { managedAccountGroups, creditBalanceText, creditUsageGroups } from "./managed-account.js";
import { CREDIT_PRICING_VERSION } from "@tutti/shared/utils";

type Delegation = ManagedAccountOverview["delegations"][number];
function delegation(patch: Partial<Delegation> = {}): Delegation {
  return {
    delegation_ref: createPrefixedId(ID_PREFIXES.hostDelegation),
    grant_ref: createPrefixedId(ID_PREFIXES.projectModelGrant),
    installation_ref: createPrefixedId(ID_PREFIXES.hostInstallation),
    relay_project_ref: createPrefixedId(ID_PREFIXES.relayProject),
    project_name: "Trial project",
    surface: "feishu",
    created_at: "2026-09-15T00:00:00.000Z",
    state: "active",
    downstream_keys: "not_requested",
    ...patch,
  };
}

describe("managed account grouping", () => {
  it("keeps legacy quota separate and groups exact microcredits before display rounding", () => {
    const legacy = {
      state: "ready",
      unit: "newapi_quota",
      remaining: 100000000,
      used: 0,
      request_count: 0,
    } as const;
    expect(creditBalanceText(legacy, "en-US")).toBe("100,000,000");
    expect(creditUsageGroups(legacy, "en-US")).toEqual([]);
    const project = createPrefixedId(ID_PREFIXES.relayProject);
    const usage: ManagedAccountUsage = {
      ...legacy,
      credits: {
        pricing_version: CREDIT_PRICING_VERSION,
        funding: "trial",
        remaining_microcredits: 118809840,
        used_microcredits: 12000,
        has_more: false,
        recent: [0, 1].map((i) => ({
          entry_ref: `cu_${String(i).repeat(32)}`,
          occurred_at: "2026-10-12T12:00:00.000Z",
          project_ref: project,
          model: "deepseek-v4-1-flash",
          microcredits: 6000,
        })),
      },
    };
    expect(creditBalanceText(usage, "zh-CN")).toBe("118");
    expect(creditUsageGroups(usage, "en-US")).toMatchObject([
      { projectRef: project, microcredits: 12000n, amount: "0" },
    ]);
    expect(creditBalanceText({ state: "not_initialized", unit: "newapi_quota" }, "en-US")).toBe("");
  });
  it("groups one grant across computers without losing pending cleanup or mutation targets", () => {
    const old = delegation({ state: "revoked", downstream_keys: "pending" });
    const active = delegation({
      grant_ref: old.grant_ref,
      relay_project_ref: old.relay_project_ref,
    });
    const rows = [old, active];
    const before = structuredClone(rows);
    const result = managedAccountGroups(rows);
    expect(result.projects).toEqual([
      {
        ref: old.grant_ref,
        entries: rows,
        representative: active,
        active: true,
        revocationPending: true,
        revoked: false,
      },
    ]);
    expect(result.computers.map((group) => group.ref)).toEqual([
      old.installation_ref,
      active.installation_ref,
    ]);
    expect(rows).toEqual(before);
  });

  it("keeps revoked and replacement grants separate even for the same project and computer", () => {
    const old = delegation({ state: "revoked", downstream_keys: "confirmed" });
    const renewed = delegation({
      relay_project_ref: old.relay_project_ref,
      installation_ref: old.installation_ref,
    });
    const result = managedAccountGroups([old, renewed]);
    expect(result.projects.map(({ ref, active, revoked }) => ({ ref, active, revoked }))).toEqual([
      { ref: old.grant_ref, active: false, revoked: true },
      { ref: renewed.grant_ref, active: true, revoked: false },
    ]);
    expect(result.computers).toHaveLength(1);
    expect(result.computers[0]).toMatchObject({
      ref: old.installation_ref,
      representative: renewed,
      active: true,
      revoked: false,
    });
  });

  it("does not claim gateway confirmation while any delegated credentials remain pending", () => {
    const confirmed = delegation({ state: "revoked", downstream_keys: "confirmed" });
    const pending = delegation({
      state: "revoked",
      downstream_keys: "pending",
      grant_ref: confirmed.grant_ref,
      relay_project_ref: confirmed.relay_project_ref,
    });
    expect(managedAccountGroups([confirmed, pending]).projects[0]).toMatchObject({
      active: false,
      revocationPending: true,
      revoked: false,
    });
    expect(managedAccountGroups([])).toEqual({ projects: [], computers: [] });
  });
});
