import { createHash } from "node:crypto";
import { promisify } from "node:util";
import {
  brotliCompress,
  brotliDecompress,
  deflate,
  gzip,
  gunzip,
  inflate,
  zstdCompress,
  zstdDecompress,
} from "node:zlib";
import sharp from "sharp";

// Optimization bounds, not new request admission limits. Larger/unknown bodies
// pass through unchanged. No URLs, local paths, prompts or credentials are read.
export const MAX_IMAGE_REQUEST_BUFFER_BYTES = 128 * 1024 * 1024;
const MIN_IMAGE_BYTES = 256 * 1024;
const MAX_EDGE = 2048;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 128;
const codecs = {
  gzip: { decode: promisify(gunzip), encode: promisify(gzip) },
  deflate: { decode: promisify(inflate), encode: promisify(deflate) },
  br: { decode: promisify(brotliDecompress), encode: promisify(brotliCompress) },
  zstd: { decode: promisify(zstdDecompress), encode: promisify(zstdCompress) },
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Only Responses image slots, never strings containing JSON or tool arguments. */
function imageSlots(request: unknown): Record<string, unknown>[] {
  if (!record(request) || !Array.isArray(request.input)) return [];
  const slots: Record<string, unknown>[] = [];
  for (const item of request.input) {
    if (!record(item)) continue;
    const content =
      item.type === "function_call_output"
        ? item.output
        : item.type === "message" || (item.type === undefined && typeof item.role === "string")
          ? item.content
          : undefined;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (record(part) && part.type === "input_image" && part.detail !== "original")
        slots.push(part);
    }
  }
  return slots;
}

/** Invocation-private cache; originals and durable Thread history are untouched. */
export class ModelRequestImages {
  private readonly cache = new Map<string, string | null>();
  private cacheBytes = 0;
  private disposed = false;

  clear(): void {
    this.disposed = true;
    this.cache.clear();
    this.cacheBytes = 0;
  }

  private remember(key: string, value: string | null): void {
    if (this.disposed || (value?.length ?? 0) > MAX_CACHE_BYTES) return;
    while (
      this.cache.size >= MAX_CACHE_ENTRIES ||
      this.cacheBytes + (value?.length ?? 0) > MAX_CACHE_BYTES
    ) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cacheBytes -= this.cache.get(oldest)?.length ?? 0;
      this.cache.delete(oldest);
    }
    this.cache.set(key, value);
    this.cacheBytes += value?.length ?? 0;
  }

  private async optimizeImage(url: string, signal: AbortSignal): Promise<string> {
    const match = /^data:image\/(png|jpeg|webp);base64,/i.exec(url);
    if (!match || url.length < (MIN_IMAGE_BYTES * 4) / 3 || signal.aborted || this.disposed)
      return url;
    const key = createHash("sha256").update(url).digest("hex");
    if (this.cache.has(key)) {
      const cached = this.cache.get(key)!;
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached ?? url;
    }
    let replacement: string | null = null;
    try {
      const base64 = url.slice(match[0].length);
      // Node's permissive base64 decoder must not repair malformed input for us.
      const bytes = Buffer.from(base64, "base64");
      if (bytes.toString("base64") !== base64) return url;
      const image = sharp(bytes, { failOn: "error", limitInputPixels: 40_000_000 });
      const metadata = await image.metadata();
      if (signal.aborted || this.disposed) return url;
      if ((metadata.pages ?? 1) > 1 || !metadata.width || !metadata.height) return url;
      // Already compact JPEG/WebP inputs do not need another lossy generation.
      if (metadata.format !== "png" && Math.max(metadata.width, metadata.height) <= MAX_EDGE) {
        this.remember(key, null);
        return url;
      }
      const pipeline = image
        .rotate()
        .resize({
          width: MAX_EDGE,
          height: MAX_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .timeout({ seconds: 5 });
      const preserveAlpha = metadata.hasAlpha === true && !(await image.clone().stats()).isOpaque;
      const encoded = await (
        preserveAlpha
          ? pipeline.png({ compressionLevel: 9 })
        : pipeline.jpeg({ quality: 85, chromaSubsampling: "4:4:4", mozjpeg: true })
      ).toBuffer();
      if (signal.aborted || this.disposed) return url;
      if (encoded.length < bytes.length * 0.9) {
        replacement = `data:image/${preserveAlpha ? "png" : "jpeg"};base64,${encoded.toString("base64")}`;
      }
    } catch {
      // Optional optimization must not break an otherwise usable model request.
    }
    this.remember(key, replacement);
    return replacement ?? url;
  }

  async optimize(body: Buffer, encoding: string | undefined, signal: AbortSignal): Promise<Buffer> {
    if (signal.aborted || this.disposed) return body;
    const codec =
      encoding && Object.hasOwn(codecs, encoding)
        ? codecs[encoding as keyof typeof codecs]
        : undefined;
    if (encoding && encoding !== "identity" && !codec) return body;
    try {
      const decoded = codec
        ? await codec.decode(body, { maxOutputLength: MAX_IMAGE_REQUEST_BUFFER_BYTES })
        : body;
      if (decoded.length > MAX_IMAGE_REQUEST_BUFFER_BYTES || !decoded.includes("data:image/"))
        return body;
      const request: unknown = JSON.parse(decoded.toString("utf8"));
      let changed = false;
      for (const slot of imageSlots(request)) {
        if (signal.aborted || this.disposed) return body;
        if (typeof slot.image_url !== "string") continue;
        const optimized = await this.optimizeImage(slot.image_url, signal);
        if (optimized !== slot.image_url) {
          slot.image_url = optimized;
          changed = true;
        }
      }
      if (!changed || signal.aborted || this.disposed) return body;
      const json = Buffer.from(JSON.stringify(request));
      const result = codec ? await codec.encode(json) : json;
      // Keep even the original HTTP compression when it is already more efficient.
      return signal.aborted || this.disposed || result.length >= body.length ? body : result;
    } catch {
      return body;
    }
  }
}
