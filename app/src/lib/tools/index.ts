import { videoTools } from "./video";
import { audioTools } from "./audio";
import { imageTools, loadOcrLanguages } from "./images";
import { pdfTools } from "./pdf";
import { fileTools } from "./files";
import DownloadTool from "../../components/tools/DownloadTool.svelte";
import JsonTool from "../../components/tools/JsonTool.svelte";
import Base64Tool from "../../components/tools/Base64Tool.svelte";
import UrlTool from "../../components/tools/UrlTool.svelte";
import UuidTool from "../../components/tools/UuidTool.svelte";
import QrTool from "../../components/tools/QrTool.svelte";
import type { ToolDef } from "../types";

const customTools: ToolDef[] = [
  { id: "download-video", name: "Download Video", desc: "Save videos from YouTube, X, TikTok, Instagram and more", cat: "Video", icon: "Download", kind: "custom", component: DownloadTool, keywords: "youtube yt-dlp save link url tiktok twitter instagram vimeo mp3" },
  { id: "qr-code", name: "QR Code", desc: "Make QR codes for links, text and Wi-Fi, or read them", cat: "Files", icon: "qr", kind: "custom", component: QrTool, keywords: "qr barcode wifi scan read generate" },
  { id: "json-formatter", name: "JSON Formatter", desc: "Pretty-print, minify and validate JSON", cat: "Developer", icon: "braces", kind: "custom", component: JsonTool, keywords: "json pretty minify validate beautify" },
  { id: "base64", name: "Base64", desc: "Encode and decode Base64 text and files", cat: "Developer", icon: "convert", kind: "custom", component: Base64Tool, keywords: "base64 encode decode" },
  { id: "uuid-generator", name: "UUID Generator", desc: "Make random v4 or time-ordered v7 UUIDs in bulk", cat: "Developer", icon: "key", kind: "custom", component: UuidTool, keywords: "uuid guid id random" },
  { id: "url-encode", name: "URL Encode / Decode", desc: "Percent-encode text and inspect query strings", cat: "Developer", icon: "link", kind: "custom", component: UrlTool, keywords: "url encode decode percent query string" },
];

export const TOOLS: ToolDef[] = [...videoTools, ...audioTools, ...imageTools, ...pdfTools, ...fileTools, ...customTools];
export const toolById = (id: string) => TOOLS.find((t) => t.id === id);

/** Tools that accept at least one of the given file extensions. */
export function toolsForExtensions(exts: string[]) {
  const set = new Set(exts.map((e) => e.toLowerCase()));
  return TOOLS.filter((t) => t.kind === "file" && t.accept && !t.accept.includes("*") && t.accept.some((a) => set.has(a)));
}

export async function initTools() {
  await loadOcrLanguages();
}

/** Subsequence fuzzy score (higher is better), or -1. */
export function fuzzy(query: string, t: ToolDef) {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const name = t.name.toLowerCase();
  if (name.startsWith(q)) return 100;
  if (name.includes(q)) return 80;
  const hay = `${name} ${t.desc.toLowerCase()} ${t.keywords ?? ""} ${t.cat.toLowerCase()}`;
  if (q.split(/\s+/).every((w) => hay.includes(w))) return 60;
  let i = 0;
  for (const ch of name) if (ch === q[i]) i++;
  return i === q.length ? 30 : -1;
}
