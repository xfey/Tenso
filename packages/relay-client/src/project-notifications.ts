import type { ProjectNotificationsBody } from "@tutti/shared/schemas/internal";
export async function reportProjectNotifications(options: {
  relayUrl: string;
  body: ProjectNotificationsBody;
  fetchImpl?: typeof fetch;
}) {
  const response = await (options.fetchImpl ?? fetch)(
    new URL("/host-control/v1/notifications", options.relayUrl),
    {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options.body),
      signal: AbortSignal.timeout(30_000),
    },
  );
  // A successful acknowledgement is bodyless from the caller's point of view.
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("notification_delivery_unavailable");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("notification_reply_invalid");
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (!(part.value instanceof Uint8Array)) throw new Error("notification_reply_invalid");
      text += new TextDecoder().decode(part.value);
      if (text.length > 256) throw new Error("notification_reply_invalid");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if ((JSON.parse(text) as { accepted?: unknown }).accepted !== true)
    throw new Error("notification_reply_invalid");
}
