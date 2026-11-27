import { describe, expect, it } from "vitest";

import {
  ID_PREFIXES,
  assertPrefixedId,
  createControlPlaneIntentId,
  createIdempotencyKey,
  createRelayDesktopEntryContinuationRef,
  createRelayPlatformSessionBootstrapRef,
  createRelayPlatformSessionRef,
  createRelayProjectRef,
  createTaskId,
  getPrefixedIdBody,
  isPrefixedId,
  isUlidBody,
  relayProjectRefFromRouteSegment,
  relayProjectRouteSegment,
} from "./index.js";

describe("prefixed opaque ids", () => {
  it("creates ULID-backed typed ids", () => {
    const taskId = createTaskId();

    expect(taskId.startsWith(ID_PREFIXES.task)).toBe(true);
    expect(isPrefixedId(taskId, ID_PREFIXES.task)).toBe(true);
    expect(isUlidBody(taskId.slice(ID_PREFIXES.task.length))).toBe(true);
  });

  it("creates typed Control Plane intent ids", () => {
    const intentId = createControlPlaneIntentId();

    expect(intentId.startsWith(ID_PREFIXES.controlPlaneIntent)).toBe(true);
    expect(isPrefixedId(intentId, ID_PREFIXES.controlPlaneIntent)).toBe(true);
  });

  it("creates Relay desktop entry continuation refs", () => {
    const continuationRef = createRelayDesktopEntryContinuationRef();

    expect(isPrefixedId(continuationRef, ID_PREFIXES.relayDesktopEntryContinuation)).toBe(true);
  });

  it("creates Relay platform bootstrap and session refs", () => {
    const bootstrapRef = createRelayPlatformSessionBootstrapRef();
    const sessionRef = createRelayPlatformSessionRef();

    expect(isPrefixedId(bootstrapRef, ID_PREFIXES.relayPlatformSessionBootstrap)).toBe(true);
    expect(isPrefixedId(sessionRef, ID_PREFIXES.relayPlatformSession)).toBe(true);
  });

  it("rejects ids with the wrong prefix or non-ULID body", () => {
    const taskId = createTaskId();

    expect(isPrefixedId(taskId, ID_PREFIXES.message)).toBe(false);
    expect(isPrefixedId("task_not-a-ulid", ID_PREFIXES.task)).toBe(false);
    expect(getPrefixedIdBody("task_not-a-ulid", ID_PREFIXES.task)).toBeNull();
  });

  it("asserts valid ids and throws on invalid ids", () => {
    const commandId = createIdempotencyKey();

    expect(() => assertPrefixedId(commandId, ID_PREFIXES.idempotency)).not.toThrow();
    expect(() => assertPrefixedId(commandId, ID_PREFIXES.task)).toThrow(
      "Expected task_<ULID> opaque id",
    );
  });

  it("maps Relay project refs to prefix-free route segments", () => {
    const relayProjectRef = createRelayProjectRef();
    const routeSegment = relayProjectRouteSegment(relayProjectRef);

    expect(routeSegment).toBe(relayProjectRef.slice(ID_PREFIXES.relayProject.length));
    expect(relayProjectRefFromRouteSegment(routeSegment)).toBe(relayProjectRef);
    expect(relayProjectRefFromRouteSegment(relayProjectRef)).toBe(relayProjectRef);
    expect(relayProjectRefFromRouteSegment("not-a-project")).toBeNull();
  });
});
