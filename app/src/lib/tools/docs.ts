// Phase 2 document + archive tools: Office → PDF, Convert Documents (LibreOffice), Create/Extract Archive (7-Zip).
import { marked } from "marked";
import { baseName, dirName, extOf, htmlToPdf, listDir, makeDir, movePath, readText, removeFile, stemOf, writeText } from "../backend";
import { lastLines } from "../media";
import type { InFile, RunCtx, ToolDef } from "../types";

const WRITER = ["doc", "docx", "docm", "odt", "rtf", "txt", "wpd", "pages", "dot", "dotx", "fodt", "htm", "html", "xml", "wps"];
export const CALC = ["xls", "xlsx", "xlsm", "ods", "csv", "fods", "numbers", "xlsb"];
const IMPRESS = ["ppt", "pptx", "pps", "ppsx", "odp", "key", "fodp"];
const OFFICE = [...WRITER, ...CALC, ...IMPRESS];
export const ARCHIVES = ["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst", "iso", "cab", "arj", "lzh", "wim", "jar", "apk", "cpio"];

const kindOf = (f: InFile) => (CALC.includes(extOf(f.name)) ? "calc" : IMPRESS.includes(extOf(f.name)) ? "impress" : "writer");

/**
 * Convert one file with headless LibreOffice into `filter` (e.g. "pdf", "docx", "csv:Text - txt - csv (StarCalc):44,34,76").
 * Uses a private profile so it works even while LibreOffice is open, then moves the result to `outPath`.
 */
export async function soffice(f: InFile, ctx: RunCtx, filter: string, outExt: string, outPath: string, locale = "", infilter = "") {
  const tmpDir = await ctx.tmp("lo-out");
  await makeDir(tmpDir);
  const profileDir = await ctx.tmp("lo-profile");
  if (locale) {
    // pin number/date formatting (e.g. en-US so CSV numbers are 1.5, not 1,5)
    await makeDir(`${profileDir}\\user`);
    await writeText(`${profileDir}\\user\\registrymodifications.xcu`, `<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><item oor:path="/org.openoffice.Setup/L10N"><prop oor:name="ooSetupSystemLocale" oor:op="fuse"><value>${locale}</value></prop></item></oor:items>`);
  }
  const profile = profileDir.replace(/\\/g, "/");
  const profileUrl = "file:///" + encodeURI(profile).replace(/#/g, "%23");
  ctx.status(`Converting ${f.name} with LibreOffice…`);
  const r = await ctx.exec("soffice", [`-env:UserInstallation=${profileUrl}`, "--headless", "--norestore", "--nolockcheck", ...(infilter ? [`--infilter=${infilter}`] : []), "--convert-to", filter, "--outdir", tmpDir, f.path]);
  const all = (await listDir(tmpDir)).filter((e) => !e.is_dir && extOf(e.name) === outExt);
  if (!all.length) throw new Error(lastLines(r.stderr) || lastLines(r.stdout) || "LibreOffice could not convert this file.");
  if (outPath.endsWith("\\*")) {
    for (const m of all) await movePath(m.path, `${outPath.slice(0, -2)}\\${m.name}`);
  } else await movePath(all[0].path, outPath);
}

const TARGETS: Record<string, { label: string; ext: string; filter: string; kinds: string[]; locale?: string }> = {
  pdf: { label: "PDF", ext: "pdf", filter: "pdf", kinds: ["writer", "calc", "impress"] },
  docx: { label: "Word (.docx)", ext: "docx", filter: "docx:MS Word 2007 XML", kinds: ["writer"] },
  odt: { label: "OpenDocument Text (.odt)", ext: "odt", filter: "odt", kinds: ["writer"] },
  rtf: { label: "Rich Text (.rtf)", ext: "rtf", filter: "rtf", kinds: ["writer"] },
  txt: { label: "Plain text (.txt)", ext: "txt", filter: "txt:Text (encoded):UTF8", kinds: ["writer"] },
  html: { label: "Web page (.html)", ext: "html", filter: "html:HTML (StarWriter)", kinds: ["writer"] },
  epub: { label: "E-book (.epub)", ext: "epub", filter: "epub", kinds: ["writer"] },
  xlsx: { label: "Excel (.xlsx)", ext: "xlsx", filter: "xlsx:Calc MS Excel 2007 XML", kinds: ["calc"] },
  ods: { label: "OpenDocument Sheet (.ods)", ext: "ods", filter: "ods", kinds: ["calc"] },
  // tokens: separator, quote, UTF-8, start row, formats, language, quote all, detect numbers, save as shown=false (raw values, not "1,5")
  csv: { label: "CSV (comma, 1.5)", ext: "csv", filter: "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false", kinds: ["calc"], locale: "en-US" },
  csvde: { label: "CSV for German Excel (semicolon, 1,5)", ext: "csv", filter: "csv:Text - txt - csv (StarCalc):59,34,76,1,,0,false,true,false,false", kinds: ["calc"], locale: "de-DE" },
  pptx: { label: "PowerPoint (.pptx)", ext: "pptx", filter: "pptx:Impress MS PowerPoint 2007 XML", kinds: ["impress"] },
  odp: { label: "OpenDocument Slides (.odp)", ext: "odp", filter: "odp", kinds: ["impress"] },
};

/** Parse 7-Zip -bsp1 progress lines like " 45% 12 + file". */
export const sevenProgress = (ctx: RunCtx) => (line: string) => {
  const m = /^\s*(\d{1,3})%/.exec(line);
  if (m) ctx.progress(Number(m[1]) / 100);
};

function commonDir(paths: string[]): string {
  const split = paths.map((p) => dirName(p).split("\\"));
  const first = split[0];
  let n = first.length;
  for (const s of split) {
    let i = 0;
    while (i < n && i < s.length && s[i].toLowerCase() === first[i].toLowerCase()) i++;
    n = i;
  }
  return first.slice(0, n).join("\\");
}

/** Markdown → standalone HTML page (sanitized: no scripts, frames or event handlers). */
export function markdownToHtml(md: string, title: string, baseDir: string, paper: string) {
  const raw = marked.parse(md.replace(/^\uFEFF/, ""), { async: false, gfm: true }) as string;
  const doc = new DOMParser().parseFromString(`<div>${raw}</div>`, "text/html");
  doc.querySelectorAll("script, iframe, object, embed, link, meta, style, form").forEach((e) => e.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || (/^(href|src|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
    }
  });
  const body = doc.body.firstElementChild!.innerHTML;
  const base = "file:///" + encodeURI(baseDir.replace(/\\/g, "/")).replace(/#/g, "%23") + "/";
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html><head><meta charset="utf-8"><base href="${base}"><title>${esc(title)}</title><style>
@page { size: ${paper === "letter" ? "letter" : "A4"}; }
body { font: 11pt/1.6 "Segoe UI", system-ui, sans-serif; color: #1f2328; margin: 0; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 .5em; page-break-after: avoid; }
h1 { font-size: 22pt; border-bottom: 1px solid #d0d7de; padding-bottom: .25em; } h2 { font-size: 16pt; border-bottom: 1px solid #d0d7de; padding-bottom: .2em; } h3 { font-size: 13pt; }
p, ul, ol, blockquote, table, pre { margin: 0 0 .9em; }
a { color: #0969da; text-decoration: none; }
code { font: 9.5pt Consolas, "Cascadia Mono", monospace; background: #f3f4f6; padding: .1em .35em; border-radius: 4px; }
pre { background: #f6f8fa; padding: 10px 12px; border-radius: 6px; overflow-wrap: anywhere; white-space: pre-wrap; page-break-inside: avoid; }
pre code { background: none; padding: 0; }
blockquote { border-left: 4px solid #d0d7de; color: #57606a; padding: 0 1em; margin-left: 0; }
table { border-collapse: collapse; } th, td { border: 1px solid #d0d7de; padding: 5px 10px; } th { background: #f6f8fa; } tr { page-break-inside: avoid; }
img { max-width: 100%; } hr { border: 0; border-top: 1px solid #d0d7de; margin: 1.5em 0; }
li input[type=checkbox] { margin-right: .4em; }
</style></head><body>${body}</body></html>`;
}

export const docTools: ToolDef[] = [
  {
    id: "markdown-to-pdf",
    name: "Markdown to PDF",
    desc: "Turn Markdown files into clean, printable PDFs",
    cat: "Documents",
    icon: "PDF",
    kind: "file",
    accept: ["md", "markdown", "mdown", "mkd", "txt"],
    batch: "each",
    keywords: "markdown md readme notes obsidian convert pdf print",
    options: [
      { key: "paper", label: "Paper", type: "seg", default: "a4", choices: [{ value: "a4", label: "A4" }, { value: "letter", label: "Letter" }] },
      { key: "margin", label: "Margins", type: "seg", default: "0.6", choices: [{ value: "0.4", label: "Narrow" }, { value: "0.6", label: "Normal" }, { value: "1", label: "Wide" }] },
      { key: "html", label: "Also save as HTML", type: "switch", default: false },
    ],
    note: "Images with relative paths (like ![](images/a.png)) are included. Links to the web stay clickable.",
    async runEach(f, ctx) {
      const md = await readText(f.path);
      const html = markdownToHtml(md, stemOf(f.name), dirName(f.path), ctx.opts.paper);
      const tmp = await ctx.tmp("page.html");
      await writeText(tmp, html);
      const out = await ctx.out(`${stemOf(f.name)}.pdf`);
      ctx.status(`Rendering ${f.name}…`);
      await htmlToPdf(tmp, out, { paper: ctx.opts.paper, landscape: false, backgrounds: true, margin: Number(ctx.opts.margin), wait_ms: 300 });
      ctx.addOutput(out);
      if (ctx.opts.html) {
        const h = await ctx.out(`${stemOf(f.name)}.html`);
        await writeText(h, html);
        ctx.addOutput(h);
      }
    },
    network: "none",
    aliases: [],
  },
  {
    id: "office-to-pdf",
    name: "Office to PDF",
    desc: "Turn Word, Excel and PowerPoint files into PDFs",
    cat: "Documents",
    icon: "PDF",
    kind: "file",
    accept: OFFICE,
    batch: "each",
    keywords: "word excel powerpoint docx xlsx pptx odt libreoffice convert pdf",
    note: "Uses your installed LibreOffice. Nothing is uploaded.",
    async runEach(f, ctx) {
      const out = await ctx.out(`${stemOf(f.name)}.pdf`);
      await soffice(f, ctx, "pdf", "pdf", out);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "convert-documents",
    name: "Convert Documents",
    desc: "Change between Word, OpenDocument, RTF, text, Excel, CSV and PowerPoint",
    cat: "Documents",
    icon: "convert",
    kind: "file",
    accept: OFFICE,
    batch: "each",
    keywords: "docx odt rtf txt xlsx ods csv pptx odp epub html libreoffice",
    options: [
      { key: "to", label: "Convert to", type: "select", default: "docx", choices: Object.entries(TARGETS).map(([value, t]) => ({ value, label: t.label })) },
    ],
    validate(files, o) {
      const t = TARGETS[o.to as string];
      const bad = files.filter((f) => !t.kinds.includes(kindOf(f)));
      if (!bad.length) return null;
      const k = kindOf(bad[0]);
      const ok = Object.values(TARGETS).filter((x) => x.kinds.includes(k)).map((x) => x.ext.toUpperCase()).join(", ");
      return `${bad[0].name} can be converted to ${ok}.`;
    },
    async runEach(f, ctx) {
      const t = TARGETS[ctx.opts.to as string];
      if (extOf(f.name) === t.ext) throw new Error(`${f.name} is already ${t.ext.toUpperCase()}.`);
      const out = await ctx.out(`${stemOf(f.name)}.${t.ext}`);
      await soffice(f, ctx, t.filter, t.ext, out, t.locale);
      if (t.ext === "csv") ctx.note("CSV export contains the first sheet only.");
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "create-archive",
    name: "Zip Files",
    desc: "Pack files and folders into a ZIP or 7z, optionally with a password",
    cat: "Files",
    icon: "compress",
    kind: "file",
    accept: ["*"],
    batch: "all",
    keywords: "zip 7z archive compress pack password encrypt",
    options: [
      { key: "name", label: "Archive name", type: "text", default: "", placeholder: "Archive" },
      { key: "format", label: "Format", type: "seg", default: "zip", choices: [{ value: "zip", label: "ZIP (opens everywhere)" }, { value: "7z", label: "7z (smaller)" }] },
      { key: "level", label: "Compression", type: "seg", default: "normal", choices: [{ value: "store", label: "None" }, { value: "fast", label: "Fast" }, { value: "normal", label: "Normal" }, { value: "max", label: "Maximum" }] },
      { key: "password", label: "Password (optional)", type: "password", default: "", placeholder: "no password" },
      { key: "hideNames", label: "Also hide file names", type: "switch", default: true, help: "7z only: nobody can see what's inside without the password.", show: (o) => o.format === "7z" && !!o.password },
    ],
    note: "Folder structure is kept relative to the files' common folder. ZIP passwords use AES-256.",
    async runAll(files, ctx) {
      const o = ctx.opts;
      const base = commonDir(files.map((f) => f.path));
      const sameDrive = !!base;
      const list = files.map((f) => (sameDrive ? f.path.slice(base.length).replace(/^\\/, "") : f.path)).join("\r\n");
      const listFile = await ctx.tmp("list.txt");
      await writeText(listFile, list);
      const name = String(o.name || "").trim().replace(/[\\/:*?"<>|]/g, "_") || (files.length === 1 ? stemOf(files[0].name) : baseName(base) || "Archive");
      const out = await ctx.out(`${name}.${o.format}`);
      const mx = ({ store: 0, fast: 1, normal: 5, max: 9 } as Record<string, number>)[o.level as string] ?? 5;
      const args = ["a", `-t${o.format}`, `-mx=${mx}`, "-bsp1", "-bso0", "-scsUTF-8", "-spf2", "-y"];
      if (o.password) {
        args.push(`-p${o.password}`);
        if (o.format === "zip") args.push("-mem=AES256");
        if (o.format === "7z" && o.hideNames) args.push("-mhe=on");
      }
      args.push(out, `@${listFile}`);
      const r = await ctx.exec("7z", args, sevenProgress(ctx), sameDrive ? base : undefined);
      if (r.code > 1) throw new Error(lastLines(r.stderr) || "7-Zip could not create the archive.");
      if (r.code === 1) ctx.note("Some files were skipped (in use by another program?).");
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "extract-archive",
    name: "Unzip Files",
    desc: "Extract ZIP, 7z, RAR, TAR, GZ and ISO archives",
    cat: "Files",
    icon: "folder",
    kind: "file",
    accept: ARCHIVES,
    batch: "each",
    keywords: "unzip extract unpack rar 7z tar gz iso decompress",
    options: [{ key: "password", label: "Password (if needed)", type: "password", default: "", placeholder: "no password" }],
    note: "Each archive is extracted into its own folder.",
    async runEach(f, ctx) {
      let stem = stemOf(f.name);
      if (/\.tar$/i.test(stem)) stem = stem.slice(0, -4);
      const dest = await ctx.out(stem);
      await makeDir(dest);
      // -p always given so 7-Zip never waits for a password prompt
      const r = await ctx.exec("7z", ["x", f.path, `-o${dest}`, `-p${ctx.opts.password ?? ""}`, "-aou", "-bsp1", "-bso0", "-y"], sevenProgress(ctx));
      // .tar.gz etc.: unpack the inner tar as well
      const inner = (await listDir(dest)).filter((e) => !e.is_dir);
      if (r.code === 0 && inner.length === 1 && extOf(inner[0].name) === "tar") {
        const r2 = await ctx.exec("7z", ["x", inner[0].path, `-o${dest}`, "-aou", "-bsp1", "-bso0", "-y"], sevenProgress(ctx));
        if (r2.code === 0) await removeFile(inner[0].path);
      }
      if (r.code !== 0) {
        const err = `${r.stderr}\n${r.stdout}`;
        if (/Wrong password|Can not open encrypted archive/i.test(err)) throw new Error(ctx.opts.password ? "Wrong password." : "This archive is password-protected. Enter the password.");
        if (/Cannot open the file as archive|is not archive/i.test(err)) throw new Error("This is not an archive 7-Zip can open (damaged or wrong type).");
        throw new Error(lastLines(err) || "Extraction failed.");
      }
      ctx.addOutput(dest);
    },
    network: "none",
    aliases: [],
  },
];

