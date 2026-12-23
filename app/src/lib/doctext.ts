// Text extraction with positions for Summarize and Ask a Document: TXT, MD, SRT/VTT, DOCX (built-in zip reader) and PDF pages.
// Pure and Node-testable: the PDF reader (pdf.js) lives in doctextload.ts.

/** One addressable piece of a document: a PDF page, a Markdown/Word heading section or a block of a plain text file. */
export interface DocSection {
  /** what a citation shows: "Page 3", "Introduction", "Part 2" */
  label: string;
  text: string;
  page?: number;
}

export interface DocText {
  name: string;
  /** file type in lower case, or "text" for pasted text */
  kind: string;
  sections: DocSection[];
}

export const DOC_EXT = ["txt", "md", "markdown", "docx", "pdf", "srt", "vtt"];
export const isDocName = (name: string) => DOC_EXT.includes((name.split(".").pop() ?? "").toLowerCase());

export const docPlainText = (d: DocText) => d.sections.map((s) => s.text).join("\n\n");

/** Blocks of this many characters when a file has no headings or pages of its own. */
const BLOCK_CHARS = 3000;

/** Collapse runs of blank lines and trailing spaces. */
export function tidy(s: string): string {
  // trailing blanks are cut by hand: a regex rescans a long blank run from every start position
  const lines = s.replace(/\r\n?/g, "\n").split("\n");
  for (let k = 0; k < lines.length - 1; k++) {
    const l = lines[k];
    let e = l.length;
    while (e > 0 && (l[e - 1] === " " || l[e - 1] === "\t" || l[e - 1] === "\u00a0")) e--;
    if (e < l.length) lines[k] = l.slice(0, e);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Text of a Markdown ATX heading line (`## Title ##`), or null. Linear: the regex form backtracks over blank runs. */
export function mdHeadingText(l: string): string | null {
  let n = 0;
  while (n < l.length && l[n] === "#") n++;
  if (n < 1 || n > 6 || n >= l.length || !/\s/.test(l[n])) return null;
  let b = n;
  while (b < l.length && /\s/.test(l[b])) b++;
  let e = l.length;
  while (e > b && /\s/.test(l[e - 1])) e--;
  if (e === b) return b - n >= 2 ? l[b - 1] : null; // "#" + blanks only: the last blank is the text
  let t = e;
  while (t > b && l[t - 1] === "#") t--;
  while (t > b && /\s/.test(l[t - 1])) t--;
  return t === b ? l[b] : l.slice(b, t);
}

/** Group paragraphs into blocks of about `BLOCK_CHARS`, labelled "Part n" (a single block is just "Text"). */
export function blockSections(text: string, prefix = "Part"): DocSection[] {
  const paras = tidy(text).split(/\n{2,}/).filter((p) => p.trim());
  const blocks: string[] = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length > BLOCK_CHARS) {
      blocks.push(cur);
      cur = "";
    }
    cur += (cur ? "\n\n" : "") + p;
  }
  if (cur) blocks.push(cur);
  if (blocks.length === 1) return [{ label: prefix === "Part" ? "Text" : `${prefix} 1`, text: blocks[0] }];
  return blocks.map((b, i) => ({ label: `${prefix} ${i + 1}`, text: b }));
}

/** Split into sections at headings; text before the first heading is "Beginning". Over-long sections stay whole (passages are cut later). */
export function headingSections(items: { heading?: string; text: string }[]): DocSection[] {
  const out: DocSection[] = [];
  let label = "Beginning";
  let buf: string[] = [];
  const flush = () => {
    const t = tidy(buf.join("\n"));
    if (t) out.push({ label, text: t });
    buf = [];
  };
  for (const it of items) {
    if (it.heading !== undefined) {
      flush();
      label = it.heading.trim().slice(0, 80) || "Untitled section";
      if (it.text) buf.push(it.text);
    } else buf.push(it.text);
  }
  flush();
  return out;
}

export function markdownSections(md: string): DocSection[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const items: { heading?: string; text: string }[] = [];
  let fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const h = !fence ? mdHeadingText(l) : null;
    items.push(h !== null ? { heading: h.replace(/[*_`]/g, ""), text: "" } : { text: l });
  }
  const secs = headingSections(items);
  return secs.length > 1 || secs[0]?.label !== "Beginning" ? secs : blockSections(md);
}

/** SRT/VTT cues → plain lines (no numbers, times or tags). Sections are blocks of the dialogue. */
export function subtitleText(src: string): string {
  const out: string[] = [];
  for (const raw of src.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n")) {
    const l = raw.trim();
    if (!l || /^\d+$/.test(l) || /-->/.test(l) || /^WEBVTT/.test(l) || /^(NOTE|STYLE|REGION)\b/.test(l)) continue;
    out.push(l.replace(/<[^>]+>/g, "").replace(/\{\\[^}]*\}/g, ""));
  }
  return out.join("\n");
}

const entity = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    const cp = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : "";
  });

// ---------------------------------------------------------------- DOCX

interface ZipEntry { name: string; method: number; csize: number; offset: number }

function zipEntries(b: Uint8Array): ZipEntry[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("This is not a Word (.docx) file.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    out.push({ name: dec.decode(b.subarray(p + 46, p + 46 + nlen)), method, csize, offset });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

async function zipRead(b: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const raw = b.subarray(start, start + e.csize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error("This Word file uses an unsupported compression.");
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Text of a .docx as heading sections (Word's Title and Heading styles). */
export async function docxSections(bytes: Uint8Array): Promise<DocSection[]> {
  const e = zipEntries(bytes).find((x) => x.name === "word/document.xml");
  if (!e) throw new Error("This is not a Word (.docx) file.");
  const xml = new TextDecoder().decode(await zipRead(bytes, e));
  const items: { heading?: string; text: string }[] = [];
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0];
    const style = /<w:pStyle w:val="([^"]*)"/.exec(p)?.[1] ?? "";
    const runs = p.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>|<w:tab\/>|<w:(?:br|cr)\/>/g) ?? [];
    const text = entity(runs.map((t) => (t === "<w:tab/>" ? "\t" : t.startsWith("<w:t>") || t.startsWith("<w:t ") ? t.replace(/<[^>]+>/g, "") : "\n")).join("")).trim();
    if (!text) continue;
    items.push(/^(Title|Heading\s?\d|heading\s?\d|Titre\d|berschrift\d|Überschrift\d)/.test(style) ? { heading: text, text: "" } : { text });
  }
  const secs = headingSections(items.map((i) => (i.heading !== undefined ? i : { text: i.text + "\n" })));
  return secs.length > 1 || secs[0]?.label !== "Beginning" ? secs : blockSections(items.map((i) => i.text).join("\n\n"));
}

// ---------------------------------------------------------------- PDF pages → sections

export function pageSections(pages: string[]): DocSection[] {
  return pages.map((t, i) => ({ label: `Page ${i + 1}`, text: tidy(t), page: i + 1 })).filter((s) => s.text);
}

// ---------------------------------------------------------------- by file type

/** Text files (and docx bytes) → sections. PDFs go through doctextload.ts. */
export async function textSections(kind: string, data: Uint8Array | string): Promise<DocSection[]> {
  const asText = () => (typeof data === "string" ? data : new TextDecoder("utf-8").decode(data)).replace(/^\uFEFF/, "");
  switch (kind) {
    case "docx":
      if (typeof data === "string") throw new Error("A Word file needs its bytes.");
      return docxSections(data);
    case "md":
    case "markdown":
      return markdownSections(asText());
    case "srt":
    case "vtt":
      return blockSections(subtitleText(asText()), "Part");
    default:
      return blockSections(asText());
  }
}

/** Pasted text as a document. */
export const pastedDoc = (text: string): DocText => ({ name: "Pasted text", kind: "text", sections: blockSections(text) });
