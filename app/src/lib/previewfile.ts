// Helpers for live previews: show existing files and temp outputs as blob URLs, clean up correctly.
import { extOf, readFile } from "./backend";
import { loadImagePath } from "./imaging";

const BROWSER_IMAGE = ["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "avif"];

export interface ImageUrl {
  url: string;
  width: number;
  height: number;
  revoke(): void;
}

/** An image file as a displayable URL (HEIC/TIFF etc. are converted via ffmpeg to a temporary PNG). */
export async function imageFileUrl(path: string): Promise<ImageUrl> {
  const ext = extOf(path);
  const img = await loadImagePath(path);
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (BROWSER_IMAGE.includes(ext)) {
    const bytes = await readFile(path);
    const url = URL.createObjectURL(new Blob([bytes]));
    return { url, width, height, revoke: () => URL.revokeObjectURL(url) };
  }
  const c = document.createElement("canvas");
  c.width = Math.max(1, width);
  c.height = Math.max(1, height);
  c.getContext("2d")!.drawImage(img, 0, 0);
  const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Could not show this image."))), "image/png"));
  const url = URL.createObjectURL(blob);
  return { url, width, height, revoke: () => URL.revokeObjectURL(url) };
}

/** A video file as a displayable blob URL. */
export async function videoFileUrl(path: string): Promise<{ url: string; revoke(): void }> {
  const bytes = await readFile(path);
  const url = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
