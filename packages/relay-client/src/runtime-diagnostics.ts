import { Value } from "@sinclair/typebox/value";
import {
  RuntimeDiagnosticsResponseSchema,
  type RuntimeDiagnosticsBody,
} from "@tutti/shared/schemas/internal";

export async function reportRuntimeDiagnostics(options: {
  relayUrl: string;
  body: RuntimeDiagnosticsBody;
  fetchImpl?: typeof fetch;
}) {
  const response = await (options.fetchImpl ?? fetch)(
    new URL("/host-control/v1/diagnostics", options.relayUrl),
    {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options.body),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("diagnostic_upload_unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array)) throw new Error("diagnostic_reply_invalid");
      size += value.length;
      if (size > 4096) throw new Error("diagnostic_reply_invalid");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const result: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!Value.Check(RuntimeDiagnosticsResponseSchema, result))
    throw new Error("diagnostic_reply_invalid");
  const expected = new Set(options.body.reports.map((r) => r.diagnostic_ref));
  if (result.accepted.some((ref) => !expected.has(ref)))
    throw new Error("diagnostic_reply_invalid");
  return result.accepted;
}
