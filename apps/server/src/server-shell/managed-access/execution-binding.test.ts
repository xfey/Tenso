import { expect, it } from "vitest";
import { bindManagedExecution, type ManagedExecutionRuntime } from "./execution-binding.js";

it("pins before execution, retains identity across leases and rejects route drift", async () => {
  const events: string[] = [];
  const owner = { kind: "task", ref: "task_fixture" } as const;
  let route = "light-v1";
  const runtime: ManagedExecutionRuntime = {
    selection: (input) => {
      expect(input).toEqual(owner);
      events.push("pin");
      return Promise.resolve({
        session_ref: "managed_session_fixture",
        route_ref: "light-v1",
        provider: { model: "tutti-light-v1", base_url: "https://models.example.test/v1" },
      });
    },
    run: async (input, duration, invoke) => {
      expect(input).toEqual(owner);
      expect(duration).toBe(121);
      events.push("lease");
      try {
        return await invoke({
          session_ref: "managed_session_fixture",
          route_ref: route,
          delegation_ref: "host_delegation_fixture",
          credential_ref: "managed_credential_fixture",
          provider: {
            model: "tutti-light-v1",
            base_url: "https://models.example.test/v1",
            api_key: "sk-test-private-key",
          },
        });
      } finally {
        events.push("revoke");
      }
    },
  };
  const access = await bindManagedExecution(runtime, owner);
  expect(events).toEqual(["pin"]);
  expect(access.config).toEqual({
    default_model: "tutti-light-v1",
    api_base_url: "https://models.example.test/v1",
  });
  for (let n = 0; n < 2; n++) {
    expect(
      await access.credentialLease(120_001, (key) => {
        expect(key).toBe("sk-test-private-key");
        events.push("invoke");
        return Promise.resolve("output");
      }),
    ).toBe("output");
  }
  route = "light-v2";
  await expect(
    access.credentialLease(120_001, () => {
      return Promise.reject(new Error("must not invoke"));
    }),
  ).rejects.toThrow("managed_route_changed");
  expect(events).toEqual([
    "pin",
    "lease",
    "invoke",
    "revoke",
    "lease",
    "invoke",
    "revoke",
    "lease",
    "revoke",
  ]);
});
