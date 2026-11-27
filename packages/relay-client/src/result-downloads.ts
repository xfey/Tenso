import {
  isResultDownloadControlResponse,
  type ResultDownloadControlBody,
  type ResultDownloadControlResponse,
} from "@tutti/shared/schemas/internal";

export async function resolveRelayResultDownload(options: {
  relayUrl: string;
  body: ResultDownloadControlBody;
  fetch?: typeof fetch;
}): Promise<ResultDownloadControlResponse> {
  try {
    const response = await (options.fetch ?? fetch)(
      new URL("/host-control/v1/result-downloads/resolve", options.relayUrl),
      {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(options.body),
        signal: AbortSignal.timeout(45_000),
      },
    );
    if (!response.ok) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (!response.body) throw new Error();
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > 32 * 1024) throw new Error();
      chunks.push(chunk);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isResultDownloadControlResponse(value)) throw new Error();
    const url = new URL(value.url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error();
    return value;
  } catch {
    throw new Error("result_download_unavailable");
  }
}
