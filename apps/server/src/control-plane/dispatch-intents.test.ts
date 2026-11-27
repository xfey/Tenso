import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  applyStoreMigrations,
  loadStoreMigrations,
  openHostProjectDatabase,
  type SqliteDatabase,
} from "../store/index.js";
import {
  claimControlPlaneIntent,
  enqueueControlPlaneIntent,
  listExpiredControlPlaneIntentClaims,
  listActiveControlPlaneIntentClaims,
  listPendingControlPlaneIntents,
  markControlPlaneIntentRunning,
  readControlPlaneIntent,
  releaseControlPlaneIntentClaim,
  renewControlPlaneIntentLease,
  requeueExpiredControlPlaneIntentClaim,
  requeueOrphanedControlPlaneIntentClaim,
  settleClaimedControlPlaneIntent,
  settlePendingControlPlaneIntent,
} from "./dispatch-intents.js";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

function withIntentDatabase<T>(operation: (db: SqliteDatabase) => T): T {
  const db = openHostProjectDatabase({ databasePath: ":memory:" });
  try {
    applyStoreMigrations(db, loadStoreMigrations(migrationsDirectory));
    return operation(db);
  } finally {
    db.close();
  }
}

describe("Control Plane durable dispatch intents", () => {
  it("deduplicates enqueue and returns pending work in stable priority order", () => {
    withIntentDatabase((db) => {
      const now = () => new Date("2026-08-21T00:00:00.000Z");
      const first = enqueueControlPlaneIntent(db, {
        kind: "task_compile_continuation",
        ownerKind: "clarification_round",
        ownerRef: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        dedupeKey: "task_compile_continuation:clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        lane: "foreground",
        priority: 20,
        now,
      });
      const duplicate = enqueueControlPlaneIntent(db, {
        kind: "task_compile_continuation",
        ownerKind: "clarification_round",
        ownerRef: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        dedupeKey: "task_compile_continuation:clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        lane: "foreground",
        priority: 20,
        now,
      });
      const higherPriority = enqueueControlPlaneIntent(db, {
        kind: "task_bound_follow_up",
        ownerKind: "clarification_round",
        ownerRef: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAW",
        dedupeKey: "task_bound_follow_up:clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAW",
        lane: "foreground",
        priority: 10,
        now,
      });

      expect(first.created).toBe(true);
      expect(duplicate).toEqual({ intent: first.intent, created: false });
      expect(listPendingControlPlaneIntents(db, { now }).map((intent) => intent.intent_id)).toEqual(
        [higherPriority.intent.intent_id, first.intent.intent_id],
      );
    });
  });

  it("uses compare-and-set for claim, running lease, release, and terminal transitions", () => {
    withIntentDatabase((db) => {
      const createdAt = () => new Date("2026-08-21T00:00:00.000Z");
      const { intent } = enqueueControlPlaneIntent(db, {
        kind: "scratchpad_refresh",
        ownerKind: "scratchpad",
        ownerRef: "current",
        dedupeKey: "scratchpad_refresh:cursor-a",
        lane: "scratchpad_background",
        now: createdAt,
      });
      const claimed = claimControlPlaneIntent(db, {
        intentId: intent.intent_id,
        claimToken: "claim-a",
        leaseExpiresAt: "2026-08-21T00:01:00.000Z",
        now: () => new Date("2026-08-21T00:00:01.000Z"),
      });

      expect(claimed).toMatchObject({ state: "claimed", claim_token: "claim-a", attempt_count: 1 });
      expect(
        claimControlPlaneIntent(db, {
          intentId: intent.intent_id,
          claimToken: "claim-b",
          leaseExpiresAt: "2026-08-21T00:01:00.000Z",
          now: () => new Date("2026-08-21T00:00:02.000Z"),
        }),
      ).toBeNull();
      expect(
        releaseControlPlaneIntentClaim(db, {
          intentId: intent.intent_id,
          claimToken: "wrong-claim",
          now: () => new Date("2026-08-21T00:00:03.000Z"),
        }),
      ).toBeNull();

      expect(
        markControlPlaneIntentRunning(db, {
          intentId: intent.intent_id,
          claimToken: "claim-a",
          leaseExpiresAt: "2026-08-21T00:02:00.000Z",
          now: () => new Date("2026-08-21T00:00:04.000Z"),
        }),
      ).toMatchObject({ state: "running", lease_expires_at: "2026-08-21T00:02:00.000Z" });
      expect(
        renewControlPlaneIntentLease(db, {
          intentId: intent.intent_id,
          claimToken: "claim-a",
          leaseExpiresAt: "2026-08-21T00:03:00.000Z",
          now: () => new Date("2026-08-21T00:00:05.000Z"),
        }),
      ).toBe(true);
      expect(
        settleClaimedControlPlaneIntent(db, {
          intentId: intent.intent_id,
          claimToken: "claim-a",
          state: "completed",
          now: () => new Date("2026-08-21T00:00:06.000Z"),
        }),
      ).toMatchObject({
        state: "completed",
        completed_at: "2026-08-21T00:00:06.000Z",
      });
      expect(readControlPlaneIntent(db, intent.intent_id)).not.toHaveProperty("claim_token");
    });
  });

  it("only requeues an expired claim when the durable token still matches", () => {
    withIntentDatabase((db) => {
      const { intent } = enqueueControlPlaneIntent(db, {
        kind: "task_compile_start",
        ownerKind: "task_compile",
        ownerRef: "wf_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        dedupeKey: "task_compile_start:wf_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        lane: "foreground",
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      });
      claimControlPlaneIntent(db, {
        intentId: intent.intent_id,
        claimToken: "old-host",
        leaseExpiresAt: "2026-08-21T00:01:00.000Z",
        now: () => new Date("2026-08-21T00:00:01.000Z"),
      });
      markControlPlaneIntentRunning(db, {
        intentId: intent.intent_id,
        claimToken: "old-host",
        leaseExpiresAt: "2026-08-21T00:01:00.000Z",
        now: () => new Date("2026-08-21T00:00:02.000Z"),
      });

      expect(
        listExpiredControlPlaneIntentClaims(db, {
          now: () => new Date("2026-08-21T00:02:00.000Z"),
        }),
      ).toHaveLength(1);
      expect(
        requeueExpiredControlPlaneIntentClaim(db, {
          intentId: intent.intent_id,
          expectedClaimToken: "new-host",
          errorCode: "stale_runtime_owner",
          now: () => new Date("2026-08-21T00:02:00.000Z"),
        }),
      ).toBeNull();
      expect(
        requeueExpiredControlPlaneIntentClaim(db, {
          intentId: intent.intent_id,
          expectedClaimToken: "old-host",
          errorCode: "stale_runtime_owner",
          now: () => new Date("2026-08-21T00:02:00.000Z"),
        }),
      ).toMatchObject({
        state: "pending",
        attempt_count: 1,
        last_error_code: "stale_runtime_owner",
      });
    });
  });

  it("lets startup requeue a non-Run claim without waiting for its old lease", () => {
    withIntentDatabase((db) => {
      const { intent } = enqueueControlPlaneIntent(db, {
        kind: "reference_summary_refresh",
        ownerKind: "reference_summary",
        ownerRef: "act_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        dedupeKey: "reference_summary_refresh:act_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        lane: "foreground",
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      });
      claimControlPlaneIntent(db, {
        intentId: intent.intent_id,
        claimToken: "old-host",
        leaseExpiresAt: "2026-08-21T01:00:00.000Z",
        now: () => new Date("2026-08-21T00:00:01.000Z"),
      });

      expect(listActiveControlPlaneIntentClaims(db)).toHaveLength(1);
      expect(
        requeueOrphanedControlPlaneIntentClaim(db, {
          intentId: intent.intent_id,
          expectedClaimToken: "old-host",
          errorCode: "host_restarted",
          now: () => new Date("2026-08-21T00:00:02.000Z"),
        }),
      ).toMatchObject({
        state: "pending",
        last_error_code: "host_restarted",
      });
    });
  });

  it("settles obsolete pending work without first inventing a runtime owner", () => {
    withIntentDatabase((db) => {
      const { intent } = enqueueControlPlaneIntent(db, {
        kind: "task_bound_follow_up",
        ownerKind: "clarification_round",
        ownerRef: "clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        dedupeKey: "task_bound_follow_up:clar_round_01ARZ3NDEKTSV4RRFFQ69G5FAV",
        lane: "foreground",
        now: () => new Date("2026-08-21T00:00:00.000Z"),
      });

      expect(
        settlePendingControlPlaneIntent(db, {
          intentId: intent.intent_id,
          state: "cancelled",
          errorCode: "owner_already_terminal",
          now: () => new Date("2026-08-21T00:00:01.000Z"),
        }),
      ).toMatchObject({
        state: "cancelled",
        last_error_code: "owner_already_terminal",
      });
      expect(listPendingControlPlaneIntents(db)).toEqual([]);
    });
  });
});
