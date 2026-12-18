import { videoTools } from "./video";
import { audioTools } from "./audio";
import { imageTools, loadOcrLanguages } from "./images";
import { pdfTools } from "./pdf";
import { fileTools } from "./files";
import { mediaTools2 } from "./media2";
import { docTools } from "./docs";
import WordCounterTool from "../../components/tools/WordCounterTool.svelte";
import CaseTool from "../../components/tools/CaseTool.svelte";
import JwtTool from "../../components/tools/JwtTool.svelte";
import TimestampTool from "../../components/tools/TimestampTool.svelte";
import DiffTool from "../../components/tools/DiffTool.svelte";
import RegexTool from "../../components/tools/RegexTool.svelte";
import CleanLinksTool from "../../components/tools/CleanLinksTool.svelte";
import UnicodeTool from "../../components/tools/UnicodeTool.svelte";
import LoremTool from "../../components/tools/LoremTool.svelte";
import PasswordTool from "../../components/tools/PasswordTool.svelte";
import CsvJsonTool from "../../components/tools/CsvJsonTool.svelte";
import BatchRenameTool from "../../components/tools/BatchRenameTool.svelte";
import DuplicatesTool from "../../components/tools/DuplicatesTool.svelte";
import OrganizeTool from "../../components/tools/OrganizeTool.svelte";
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
  // Phase 2
  { id: "word-counter", name: "Word Counter", desc: "Count words, characters and sentences, with reading time", cat: "Documents", icon: "words", kind: "custom", component: WordCounterTool, keywords: "count words characters letters sentences reading time essay" },
  { id: "case-converter", name: "Case Converter", desc: "UPPER, lower, Title, Sentence, camelCase, snake_case and more", cat: "Documents", icon: "aa", kind: "custom", component: CaseTool, keywords: "uppercase lowercase title case camel snake kebab capitalize" },
  { id: "jwt-decoder", name: "JWT Decoder", desc: "Read a JSON Web Token's claims and check its signature", cat: "Developer", icon: "key", kind: "custom", component: JwtTool, keywords: "jwt token decode verify bearer oauth claims exp" },
  { id: "timestamp", name: "Timestamp Converter", desc: "Convert Unix timestamps and dates in every format", cat: "Developer", icon: "clock", kind: "custom", component: TimestampTool, keywords: "unix epoch time date iso 8601 utc convert" },
  { id: "text-diff", name: "Compare Text", desc: "See exactly what changed between two texts or files", cat: "Developer", icon: "diff", kind: "custom", component: DiffTool, keywords: "diff compare difference text files changes patch" },
  { id: "regex-tester", name: "Regex Tester", desc: "Try regular expressions with live matches and replace", cat: "Developer", icon: "regex", kind: "custom", component: RegexTool, keywords: "regex regular expression match test replace pattern" },
  { id: "clean-links", name: "Clean Links", desc: "Strip tracking junk (utm, fbclid…) and unwrap redirect links", cat: "Developer", icon: "link", kind: "custom", component: CleanLinksTool, keywords: "tracking utm fbclid gclid privacy url clean redirect amazon" },
  { id: "unicode-inspector", name: "Unicode Inspector", desc: "Reveal invisible characters, look-alikes and code points", cat: "Developer", icon: "type", kind: "custom", component: UnicodeTool, keywords: "unicode utf-8 invisible zero width character code point homoglyph emoji" },
  { id: "lorem-ipsum", name: "Lorem Ipsum", desc: "Placeholder text in paragraphs, sentences or words", cat: "Developer", icon: "text", kind: "custom", component: LoremTool, keywords: "lorem ipsum placeholder dummy text filler" },
  { id: "password-generator", name: "Password Generator", desc: "Strong passwords, passphrases and PINs", cat: "Developer", icon: "shield", kind: "custom", component: PasswordTool, keywords: "password passphrase pin random secure generate diceware" },
  { id: "csv-json", name: "CSV ⇄ JSON", desc: "Convert spreadsheets to JSON and back", cat: "Developer", icon: "table", kind: "custom", component: CsvJsonTool, keywords: "csv json convert table spreadsheet excel" },
  { id: "batch-rename", name: "Batch Rename", desc: "Rename many files at once with find/replace, numbering and case", cat: "Files", icon: "rename", kind: "custom", component: BatchRenameTool, keywords: "rename files bulk mass numbering replace extension" , acceptsDrop: true },
  { id: "find-duplicates", name: "Find Duplicates", desc: "Find identical files and free up space safely", cat: "Files", icon: "duplicate", kind: "custom", component: DuplicatesTool, keywords: "duplicate files same identical clean space dedupe" , acceptsDrop: true },
  { id: "organize-downloads", name: "Organize Downloads", desc: "Sort a messy folder by type, website or month", cat: "Files", icon: "sort", kind: "custom", component: OrganizeTool, keywords: "organize sort tidy downloads folder clean website source" , acceptsDrop: true },
];

export const TOOLS: ToolDef[] = [...videoTools, ...mediaTools2.filter((t) => t.cat === "Video"), ...audioTools, ...imageTools, ...mediaTools2.filter((t) => t.cat !== "Video"), ...pdfTools, ...docTools, ...fileTools, ...customTools];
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
