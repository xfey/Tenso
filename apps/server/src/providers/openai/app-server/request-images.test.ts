import {
  brotliCompressSync,
  brotliDecompressSync,
  gzipSync,
  gunzipSync,
  zstdCompressSync,
  zstdDecompressSync,
} from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ModelRequestImages } from "./request-images.js";

async function image(width = 800, height = 600, alpha = false): Promise<Buffer> {
  const channels = alpha ? 4 : 3;
  const pixels = Buffer.alloc(width * height * channels);
  let seed = 42;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  return sharp(pixels, { raw: { width, height, channels } }).png().toBuffer();
}

function url(bytes: Buffer) {
  return `data:image/png;base64,${bytes.toString("base64")}`;
}
function request(imageUrl: string, detail = "high") {
  return {
    model: "fixture",
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Keep every word." }],
      },
      {
        type: "function_call",
        call_id: "image-call",
        name: "view_image",
        arguments: '{"path":"original.png"}',
      },
      {
        type: "function_call_output",
        call_id: "image-call",
        output: [{ type: "input_image", image_url: imageUrl, detail }],
      },
    ],
  };
}
function imageUrl(body: Buffer): string {
  const value = JSON.parse(body.toString()) as ReturnType<typeof request>;
  return value.input[2]!.output![0]!.image_url;
}
function imageBytes(body: Buffer): Buffer {
  return Buffer.from(imageUrl(body).split(",")[1]!, "base64");
}
const signal = () => new AbortController().signal;

describe("model-only screenshot copies", () => {
  it("reduces opaque PNGs while preserving text, order, tool identity, detail and original bytes", async () => {
    const original = await image();
    const originalCopy = Buffer.from(original);
    const input = request(url(original));
    const body = Buffer.from(JSON.stringify(input));
    const optimizer = new ModelRequestImages();
    const output = await optimizer.optimize(body, undefined, signal());
    expect(output.length).toBeLessThan(body.length * 0.5);
    const changed = JSON.parse(output.toString()) as typeof input;
    expect(changed.input[2]!.output![0]!.image_url).toMatch(/^data:image\/jpeg;base64,/);
    changed.input[2]!.output![0]!.image_url = input.input[2]!.output![0]!.image_url;
    expect(changed).toEqual(input);
    expect(original.equals(originalCopy)).toBe(true);
    expect(await sharp(imageBytes(output)).metadata()).toMatchObject({
      width: 800,
      height: 600,
      format: "jpeg",
    });
    expect((await optimizer.optimize(body, undefined, signal())).equals(output)).toBe(true);
    optimizer.clear();
    expect(await optimizer.optimize(body, undefined, signal())).toBe(body);
  });

  it("bounds a large image's dimensions without enlarging small images or altering explicit originals", async () => {
    const original = await image(2100, 1100);
    const optimizer = new ModelRequestImages();
    const output = await optimizer.optimize(
      Buffer.from(JSON.stringify(request(url(original)))),
      undefined,
      signal(),
    );
    expect(await sharp(imageBytes(output)).metadata()).toMatchObject({ width: 2048, height: 1073 });
    const exact = Buffer.from(JSON.stringify(request(url(original), "original")));
    expect(await optimizer.optimize(exact, undefined, signal())).toBe(exact);
  });

  it("preserves actual transparency and does not re-encode already compact JPEGs", async () => {
    const original = await image(800, 600, true);
    const optimizer = new ModelRequestImages();
    const output = await optimizer.optimize(
      Buffer.from(JSON.stringify(request(url(original)))),
      undefined,
      signal(),
    );
    expect(await sharp(imageBytes(output)).metadata()).toMatchObject({
      format: "png",
      hasAlpha: true,
    });
    expect(
      (await sharp(imageBytes(output)).raw().toBuffer()).equals(
        await sharp(original).raw().toBuffer(),
      ),
    ).toBe(true);
    const jpeg = await sharp(await image())
      .jpeg({ quality: 90 })
      .toBuffer();
    const body = Buffer.from(
      JSON.stringify(request(`data:image/jpeg;base64,${jpeg.toString("base64")}`)),
    );
    expect(await optimizer.optimize(body, undefined, signal())).toBe(body);
  });

  it("compresses opaque RGBA screenshots without introducing a background color", async () => {
    const rgba = await sharp(await image())
      .ensureAlpha()
      .png()
      .toBuffer();
    const body = Buffer.from(JSON.stringify(request(url(rgba))));
    const output = await new ModelRequestImages().optimize(body, undefined, signal());
    expect(imageUrl(output)).toMatch(/^data:image\/jpeg;/);
    expect(output.length).toBeLessThan(body.length * 0.5);
  });

  it.each([
    ["gzip", gzipSync, gunzipSync],
    ["br", brotliCompressSync, brotliDecompressSync],
    ["zstd", zstdCompressSync, zstdDecompressSync],
  ] as const)(
    "retains %s HTTP encoding and only changes structured image slots",
    async (encoding, encode, decode) => {
      const data = url(await image());
      const input = {
        input: [
          {
            role: "user",
            content: [
              { type: "input_image", image_url: data },
              { type: "input_text", text: "unchanged" },
            ],
          },
        ],
        tools: [],
      };
      const original = encode(Buffer.from(JSON.stringify(input)));
      const output = await new ModelRequestImages().optimize(original, encoding, signal());
      expect(output.length).toBeLessThan(original.length * 0.6);
      const result = JSON.parse(decode(output).toString()) as typeof input;
      expect(result.input[0]!.content[0]!.image_url).toMatch(/^data:image\/jpeg;/);
      result.input[0]!.content[0]!.image_url = data;
      expect(result).toEqual(input);
    },
  );

  it("leaves malformed, unsupported, textual and aborted inputs byte-for-byte unchanged", async () => {
    const data = url(await image());
    const optimizer = new ModelRequestImages();
    for (const value of [
      { input: [{ type: "message", content: [{ type: "input_text", text: data }] }] },
      {
        input: [
          {
            type: "function_call_output",
            output: JSON.stringify({ type: "input_image", image_url: data }),
          },
        ],
      },
      { tools: [{ type: "input_image", image_url: data }] },
      request("https://private.invalid/image.png"),
      request("file:///private/image.png"),
      request(data + "broken"),
      request(`data:image/png;base64,${Buffer.alloc(300_000).toString("base64")}`),
    ]) {
      const body = Buffer.from(JSON.stringify(value));
      expect(await optimizer.optimize(body, undefined, signal())).toBe(body);
    }
    for (const [body, encoding] of [
      [Buffer.from('{"input":'), undefined],
      [Buffer.from(data), "gzip"],
      [Buffer.from(data), "unknown"],
    ] as const) {
      expect(await optimizer.optimize(body, encoding, signal())).toBe(body);
    }
    const body = Buffer.from(JSON.stringify(request(data)));
    expect(await optimizer.optimize(body, undefined, AbortSignal.abort())).toBe(body);
  });
});
