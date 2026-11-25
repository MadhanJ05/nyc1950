// decodeGray lives here, apart from `geometryOps.ts`, so that `evidence.ts` (and the MCP server) can decode a page
// without importing the page operations and the model client.

import sharp from "sharp";
import { ImageDecodeError, decodeSemaphore } from "./images";
import type { GrayImage } from "./lineGeometry";

/**
 * Decodes image bytes to one grayscale channel, row-major, 0 = black. Runs inside the 4-decode semaphore of
 * `images.ts`, so the raw-pixel memory of all decodes together stays bounded. Throws `ImageDecodeError` when the
 * bytes cannot be decoded.
 */
export async function decodeGray(bytes: Uint8Array): Promise<GrayImage> {
  return decodeSemaphore.run(async () => {
    try {
      const { data, info } = await sharp(bytes).removeAlpha().grayscale().raw().toBuffer({ resolveWithObject: true });
      if (info.channels !== 1 || info.width < 1 || info.height < 1 || data.length !== info.width * info.height) {
        throw new Error("not a single-channel raster");
      }
      return { width: info.width, height: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  });
}
