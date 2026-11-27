import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

// Rasterize each backing scale from the same vector. AppKit owns template tinting.
export async function writeStatusBarIcon(resources) {
  const source = await readFile(new URL("./Assets/TensoStatus.svg", import.meta.url));
  await mkdir(resources, { recursive: true });
  for (const scale of [1, 2]) {
    await sharp(source, { density: 72 * scale })
      .resize(18 * scale, 18 * scale)
      .png()
      .toFile(join(resources, `TensoStatusTemplate${scale === 2 ? "@2x" : ""}.png`));
  }
}
