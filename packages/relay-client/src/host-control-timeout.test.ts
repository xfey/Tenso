import { createServer, type Server } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it } from "vitest";
import { createProjectId } from "@tutti/shared/ids";
import { registerRelayHostConnection } from "./host-control.js";
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture address");
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
const base = () => ({
  projectId: createProjectId(),
  hostRegistrationSecret: "fixture-secret",
  displayName: "slow fixture",
  serverVersion: "fixture",
});
it("accepts a real registration response slower than the old five-second deadline", async () => {
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += chunk;
      await sleep(6100);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          command_id: (JSON.parse(body) as { command_id: string }).command_id,
          disposition: { kind: "registered" },
        }),
      );
    })().catch(() => response.destroy());
  });
  try {
    const relayUrl = await listen(server);
    expect((await registerRelayHostConnection({ ...base(), relayUrl })).disposition.kind).toBe(
      "registered",
    );
  } finally {
    await close(server);
  }
}, 15_000);
it("keeps the deadline through a stalled response body and classifies interruption as retryable", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"command_id":');
  });
  try {
    const relayUrl = await listen(server);
    await expect(
      registerRelayHostConnection({ ...base(), relayUrl, timeoutMs: 80 }),
    ).rejects.toMatchObject({ code: "relay_unavailable", retryable: true });
  } finally {
    await close(server);
  }
});
