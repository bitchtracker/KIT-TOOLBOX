// Thin typed wrappers around the Rust commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface ProcResult {
  code: number;
  cancelled: boolean;
  stdout: string;
  stderr: string;
}
export interface FileEntry {
  path: string;
  name: string;
  size: number;
}

type LineHandler = (line: string, stream: "out" | "err") => void;
const handlers = new Map<string, LineHandler>();
let listening: Promise<unknown> | null = null;

function ensureListener() {
  listening ??= listen<{ id: string; stream: "out" | "err"; line: string }>("proc-line", (e) => {
    handlers.get(e.payload.id)?.(e.payload.line, e.payload.stream);
  });
  return listening;
}

let seq = 0;
export const newProcId = (prefix = "p") => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/**
 * Engines that are not in the installer wait here until they are installed: `engines.svelte.ts` registers a hook for
 * `yt-dlp` that shows the first-use download dialog. A hook that throws (the user said no) stops the run.
 */
export const beforeRun: Record<string, () => Promise<void>> = {};

/** Run an engine (ffmpeg, ffprobe, yt-dlp, qpdf, soffice) and stream its output lines. */
export async function runProcess(
  program: string,
  args: string[],
  opts: { id?: string; onLine?: LineHandler; cwd?: string; keepLines?: number; stdin?: boolean } = {},
): Promise<ProcResult> {
  await beforeRun[program]?.();
  await ensureListener();
  const id = opts.id ?? newProcId(program);
  if (opts.onLine) handlers.set(id, opts.onLine);
  try {
    return await invoke<ProcResult>("run_process", {
      id,
      program,
      args,
      cwd: opts.cwd ?? null,
      keepLines: opts.keepLines ?? null,
      stdin: opts.stdin ?? null,
    });
  } finally {
    handlers.delete(id);
  }
}

export const runCapture = async (program: string, args: string[]) => {
  await beforeRun[program]?.();
  return invoke<ProcResult>("run_capture", { program, args });
};
export const cancelProcess = (id: string) => invoke<void>("cancel_process", { id });
/** Files below the given paths (folders are expanded). A folder tree too big or too deep to list in full is announced, not cut silently. */
export const expandPaths = async (paths: string[]): Promise<FileEntry[]> => {
  const r = await invoke<{ files: FileEntry[]; truncated: boolean }>("expand_paths", { paths });
  if (r.truncated) void import("./state.svelte").then((m) => m.toast("That folder is very large or deeply nested: only part of it was loaded."));
  return r.files;
};
export const readText = (path: string) => invoke<string>("read_text", { path });
export const writeText = (path: string, text: string) => invoke<void>("write_text", { path, text });
export const fileSize = (path: string) => invoke<number>("file_size", { path });
export const makeDir = (path: string) => invoke<void>("make_dir", { path });
export const removeFile = (path: string) => invoke<void>("remove_file", { path });
export const tempDir = () => invoke<string>("temp_dir");
export const defaultOutputRoot = () => invoke<string>("default_output_root");
export const makeOutputDir = (root: string) => invoke<string>("make_output_dir", { root });
export const uniquePath = (dir: string, name: string) => invoke<string>("unique_path", { dir, name });
export const reveal = (path: string) => invoke<void>("reveal", { path });
export const openPath = (path: string) => invoke<void>("open_path", { path });
/** Open any web address (http/https only) in the default browser; `openUrl` below is limited to Kit's help-link hosts. */
export const openWebUrl = (url: string) => invoke<void>("open_url", { url });
export const keepAwake = (on: boolean) => invoke<void>("keep_awake", { on });
export const engines = () => invoke<{ bin_dir: string; ffmpeg_dir: string; soffice: string | null }>("engines");
export const ocrImage = (path: string, lang?: string) =>
  invoke<{ text: string; language: string; lines: number }>("ocr_image", { path, lang: lang ?? null });
export const ocrLanguages = () => invoke<{ tag: string; name: string }[]>("ocr_languages");
export const ocrMaxDimension = () => invoke<number>("ocr_max_dimension");
export const stripMetadata = (input: string, output: string) =>
  invoke<string>("strip_metadata", { input, output });
export const optimizePng = (input: string, output: string, level: number, strip: boolean) =>
  invoke<void>("optimize_png", { input, output, level, strip });
export const hashFile = (id: string, path: string, algos: string[]) =>
  invoke<Record<string, string>>("hash_file", { id, path, algos });

export interface DirEntry { path: string; name: string; size: number; modified: number; is_dir: boolean }
export const movePath = (from: string, to: string) => invoke<void>("move_path", { from, to });
export const pathExists = (path: string) => invoke<boolean>("path_exists", { path });
export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });
export const recycle = (paths: string[]) => invoke<number>("recycle", { paths });
export const recycleBinEnabled = (path: string) => invoke<boolean>("recycle_bin_enabled", { path });

/** Run the bundled ExifTool (arguments go through a UTF-8 argument file, never a shell). */
export const exiftoolRun = (args: string[], timeoutSecs?: number, o: { id?: string; aiTags?: boolean } = {}) =>
  invoke<{ code: number; stdout: string; stderr: string; cancelled: boolean }>("exiftool_run", { args, timeoutSecs, id: o.id ?? null, aiTags: o.aiTags ?? null });
export const procWrite = (id: string, data: string) => invoke<void>("proc_write", { id, data });
export const listCaptureDevices = () => invoke<string[]>("list_capture_devices");
export interface PrintOpts { paper: "a4" | "letter"; landscape: boolean; backgrounds: boolean; margin: number; wait_ms: number }
/** Print a web page (http/https URL) or a local .html file to PDF with WebView2. */
export const htmlToPdf = (url: string, out: string, opts: PrintOpts) => invoke<void>("html_to_pdf", { url, out, opts });

export const compressPdfImages = (input: string, output: string, quality: number, maxDim: number) =>
  invoke<{ images: number; recompressed: number; bytes_before: number; bytes_after: number }>("compress_pdf_images", { input, output, quality, maxDim });
export const extractPdfImages = (input: string, outDir: string, minSize: number) =>
  invoke<{ found: number; saved: string[]; skipped: number }>("extract_pdf_images", { input, outDir, minSize });
/** First `len` bytes of a file (max 1 MB). */
export async function readHead(path: string, len: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await invoke<ArrayBuffer>("read_head", { path, len }));
}
export const splitFile = (path: string, outDir: string, partSize: number) => invoke<string[]>("split_file", { path, outDir, partSize });
export const joinFiles = (parts: string[], out: string) => invoke<number>("join_files", { parts, out });

// ---- Song Identifier (the only online tool besides downloads/web/map lookups) ----
export interface HttpReply { status: number; body: string; ms: number }
/** Debug builds only: point requests at a test server / shorten the timeout (ignored in release builds). */
export interface SongIdTestHook { base?: string; timeout_ms?: number; throttle_ms?: number; backoff_ms?: number }
export const songidAnalyze = (id: string, path: string, bins: number) =>
  invoke<{ duration: number; peaks: number[] }>("songid_analyze", { id, path, bins });
export async function songidSample(id: string, path: string, start: number, duration: number): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await invoke<ArrayBuffer>("songid_sample", { id, path, start, duration }));
}
export const songidRecognize = (id: string, signature: string, sampleMs: number, test?: SongIdTestHook) =>
  invoke<HttpReply>("songid_recognize", { id, signature, sampleMs, test: test ?? null });
export const songidLookup = (id: string, url: string) => invoke<HttpReply>("songid_lookup", { id, url });
/** Cover art through Rust (fixed image hosts only), so the webview never contacts the image host itself. */
export async function songidArtwork(id: string, url: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await invoke<ArrayBuffer>("songid_artwork", { id, url }));
}
export const songidOpen = (url: string) => invoke<void>("songid_open", { url });
export const songidCancel = (id: string) => invoke<void>("songid_cancel", { id });

export async function readFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}

export async function writeFile(path: string, data: Uint8Array): Promise<void> {
  await invoke("write_file", data, { headers: { path: encodeURIComponent(path) } });
}

// ---- path helpers (Windows paths) ----
export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
export const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
export const extOf = (p: string) => {
  const b = baseName(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
};
export const stemOf = (p: string) => {
  const b = baseName(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(0, i) : b;
};
export const joinPath = (...parts: string[]) => parts.join("\\").replace(/\\{2,}/g, "\\");

/** Streamed file output: `create` starts a new file (fails if it exists), later chunks append. */
export async function appendFile(path: string, data: Uint8Array, create: boolean): Promise<void> {
  await invoke("append_file", data, { headers: { path: encodeURIComponent(path), mode: create ? "new" : "append" } });
}

/** Open a help link (allow-listed hosts only) in the default browser. */
export const openUrl = (url: string) => invoke<void>("ai_open", { url });
