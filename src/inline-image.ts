/**
 * Bounded image downscaling for MCP image content blocks.
 *
 * A raw 1600×900 GPU frame is a 1.5–1.8 MB PNG; base64 inflates it to ~2.4 MB
 * inside the model context. Everything this host needs for visual review fits
 * comfortably under ~300 KB, so captures are downscaled to a long edge of
 * 1280 px, re-encoded as JPEG quality 80, and only returned inline when they
 * land under the byte cap. The full-resolution original always stays on disk.
 *
 * macOS `sips` is used instead of sharp: zero dependencies, already present on
 * every supported host, and synchronous failure modes are easy to reason about.
 * The output is validated with PNG/JPEG magic bytes before it is trusted.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export const IMAGE_INLINE_MAX_EDGE = 1280;
export const IMAGE_INLINE_JPEG_QUALITY = 80;
export const IMAGE_INLINE_MAX_BYTES = 300 * 1024;

export interface BoundedImage {
  /** Base64 JPEG payload, or undefined when the image could not be produced. */
  data?: string;
  mimeType: "image/jpeg";
  width?: number;
  height?: number;
  bytes: number;
  /** Full-resolution source stays untouched; this is the inline copy's size. */
  sourceBytes: number;
  downscaled: boolean;
}

function isJpeg(data: Buffer): boolean {
  return data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
}

/**
 * Produce the inline copy. Returns undefined when `sips` is unavailable or
 * fails — callers fall back to text-only output; this is a rendering
 * convenience, not a correctness path.
 */
export function boundedInlineImage(
  absolutePath: string,
  options?: { maxEdge?: number; quality?: number; maxBytes?: number },
): BoundedImage | undefined {
  const maxEdge = options?.maxEdge ?? IMAGE_INLINE_MAX_EDGE;
  const quality = options?.quality ?? IMAGE_INLINE_JPEG_QUALITY;
  const maxBytes = options?.maxBytes ?? IMAGE_INLINE_MAX_BYTES;
  const sourceBytes = statSync(absolutePath).size;

  const dir = mkdtempSync(join(tmpdir(), "devspace-inline-"));
  const out = join(dir, `inline-${randomBytes(6).toString("hex")}.jpg`);
  try {
    const run = spawnSync("sips", [
      "-s", "format", "jpeg",
      "-s", "formatOptions", String(quality),
      "-Z", String(maxEdge),
      absolutePath,
      "--out", out,
    ], { timeout: 20_000, windowsHide: true });
    if (run.status !== 0) return undefined;

    let data = readFileSync(out);
    if (!isJpeg(data)) return undefined;

    // A highly detailed noisy frame can still exceed the cap at quality 80;
    // step the quality down before giving up on an inline copy.
    let step = quality;
    while (data.length > maxBytes && step > 40) {
      step -= 20;
      const retry = spawnSync("sips", [
        "-s", "format", "jpeg",
        "-s", "formatOptions", String(step),
        "-Z", String(maxEdge),
        absolutePath,
        "--out", out,
      ], { timeout: 20_000, windowsHide: true });
      if (retry.status !== 0) return undefined;
      data = readFileSync(out);
      if (!isJpeg(data)) return undefined;
    }
    if (data.length > maxBytes) return undefined;

    return {
      data: data.toString("base64"),
      mimeType: "image/jpeg",
      bytes: data.length,
      sourceBytes,
      downscaled: true,
    };
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
