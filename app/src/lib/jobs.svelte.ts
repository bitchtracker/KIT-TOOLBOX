// Job queue. Jobs live here (not in the tool screens) so they keep running when you switch tools.
import {
  cancelProcess, exiftoolRun, fileSize, keepAwake, makeOutputDir, newProcId, recycle, removeFile, reveal, runProcess, tempDir, uniquePath, joinPath,
} from "./backend";
import { partialsToClean } from "./toolsafety";
import { lastLines } from "./media";
import { settings } from "./state.svelte";
import type { InFile, Job, RunCtx, ToolDef } from "./types";

export const jobs = $state<Job[]>([]);

const cancelFlags = new Map<string, boolean>();
const currentProc = new Map<string, string>();

export class Cancelled extends Error {
  constructor() {
    super("Cancelled");
  }
}

export const runningCount = () => jobs.filter((j) => j.status === "running").length;

/** Apply the keep-awake setting to the current state (called when jobs start/end and when the setting changes). */
export function syncKeepAwake() {
  keepAwake(settings.keepAwake && runningCount() > 0).catch(() => {});
}

export function latestJobFor(toolId: string) {
  for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].toolId === toolId) return jobs[i];
  return undefined;
}

export async function cancelJob(id: string) {
  cancelFlags.set(id, true);
  const p = currentProc.get(id);
  if (p) await cancelProcess(p);
}

export function clearFinished() {
  for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].status !== "running") jobs.splice(i, 1);
}

/** `extra.outRoot`: put the results below this folder instead of the output folder of the settings; `extra.origin`: who started the job (an MCP client), shown in the job notes. */
export function startJob(tool: ToolDef, files: InFile[], opts: Record<string, any>, extra: { outRoot?: string; origin?: string } = {}): Job {
  const id = newProcId("job");
  jobs.push({
    id,
    toolId: tool.id,
    toolName: tool.name,
    status: "running",
    files: files.map((f) => ({ name: f.name, path: f.path, size: f.size, status: "queued", progress: 0 })),
    progress: 0,
    statusText: "Starting…",
    outDir: "",
    outputs: [],
    texts: [],
    notes: extra.origin ? [`Started by ${extra.origin} over MCP`] : [],
    inBytes: files.reduce((a, f) => a + (f.size || 0), 0),
    outBytes: 0,
    startedAt: Date.now(),
  });
  // Use the reactive proxy, not the plain object.
  const job = jobs[jobs.length - 1];
  run(job, tool, files, { ...opts }, extra.outRoot);
  return job;
}

async function run(job: Job, tool: ToolDef, files: InFile[], opts: Record<string, any>, outRoot?: string) {
  syncKeepAwake();
  const temps: string[] = [];
  let tmpRoot = "";
  try {
    job.outDir = tool.inPlace?.(opts) ? "" : await makeOutputDir(outRoot ?? settings.outputRoot);
    tmpRoot = await tempDir();
  } catch (e) {
    job.status = "failed";
    job.error = `Could not create the output folder: ${e}`;
    job.endedAt = Date.now();
    syncKeepAwake();
    return;
  }

  /** Output paths handed out by `ctx.out()` for the unit that is running; whatever is not a registered result when the unit fails is partial. */
  let owned: string[] = [];
  const discardPartials = async () => {
    const stale = partialsToClean(owned, job.outputs);
    owned = [];
    if (!stale.length) return;
    // Recycle Bin, never a permanent delete; a missing path is skipped by the command.
    await recycle(stale).catch((e) => job.notes.push(`Could not remove unfinished output: ${e}`));
  };
  const isCancelled = () => cancelFlags.get(job.id) === true;
  let unitIndex = 0;
  const units = tool.batch === "all" ? 1 : files.length;
  let unitProgress = 0;
  const setOverall = () => {
    job.progress = Math.min(1, (unitIndex + unitProgress) / units);
  };

  const ctx = (fileIdx: number | null): RunCtx => {
  const c: RunCtx = {
    opts,
    outDir: job.outDir,
    progress(f) {
      unitProgress = Math.max(0, Math.min(1, f));
      if (fileIdx !== null) job.files[fileIdx].progress = unitProgress;
      else job.files.forEach((jf) => (jf.progress = unitProgress));
      setOverall();
    },
    status(s) {
      job.statusText = s;
    },
    async out(name) {
      const p = await uniquePath(job.outDir, name);
      if (job.outDir) owned.push(p);
      return p;
    },
    async tmp(name) {
      const p = await uniquePath(tmpRoot, `${job.id}-${name}`);
      temps.push(p);
      return p;
    },
    async ffmpeg(args, durationSec, range = [0, 1]) {
      if (isCancelled()) throw new Cancelled();
      const procId = newProcId("ff");
      currentProc.set(job.id, procId);
      const [r0, r1] = range;
      const res = await runProcess(
        "ffmpeg",
        ["-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", ...args],
        {
          id: procId,
          onLine: (line, stream) => {
            if (stream !== "out" || !durationSec) return;
            const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
            if (m) c.progress(r0 + (r1 - r0) * Math.min(1, Number(m[1]) / 1e6 / durationSec));
          },
        },
      );
      currentProc.delete(job.id);
      if (res.cancelled || isCancelled()) throw new Cancelled();
      if (res.code !== 0) throw new Error(friendlyFfmpegError(res.stderr));
      c.progress(r1);
    },
    async exec(program, args, onLine, cwd) {
      if (isCancelled()) throw new Cancelled();
      const procId = newProcId(program);
      currentProc.set(job.id, procId);
      const res = await runProcess(program, args, { id: procId, onLine, cwd });
      currentProc.delete(job.id);
      if (res.cancelled || isCancelled()) throw new Cancelled();
      return res;
    },
    async exiftool(args, o = {}) {
      if (isCancelled()) throw new Cancelled();
      const procId = newProcId("et");
      currentProc.set(job.id, procId);
      try {
        const res = await exiftoolRun(args, o.timeout, { id: procId, aiTags: o.aiTags });
        if (res.cancelled || isCancelled()) throw new Cancelled();
        return res;
      } finally {
        currentProc.delete(job.id);
      }
    },
    fileResult(r) {
      if (fileIdx === null) return;
      const jf = job.files[fileIdx];
      jf.outcome = r.outcome;
      jf.detail = r.detail;
      jf.data = r.data;
    },
    addOutput(p) {
      job.outputs.push(p);
    },
    addText(title, text) {
      job.texts.push({ title, text });
    },
    note(msg) {
      job.notes.push(msg);
    },
    isCancelled,
  };
  return c;
  };

  try {
    if (tool.batch === "all") {
      job.files.forEach((f) => (f.status = "running"));
      job.statusText = `${tool.name}…`;
      try {
        await tool.runAll!(files, ctx(null));
      } catch (e) {
        await discardPartials();
        throw e;
      }
      owned = [];
      job.files.forEach((f) => ((f.status = "done"), (f.progress = 1)));
    } else {
      for (let i = 0; i < files.length; i++) {
        if (isCancelled()) break;
        unitIndex = i;
        unitProgress = 0;
        owned = [];
        const jf = job.files[i];
        jf.status = "running";
        job.statusText = files.length > 1 ? `${i + 1} of ${files.length}: ${files[i].name}` : files[i].name;
        try {
          await tool.runEach!(files[i], ctx(i));
          jf.status = "done";
          jf.progress = 1;
        } catch (e) {
          await discardPartials();
          if (e instanceof Cancelled) {
            jf.status = "cancelled";
            break;
          }
          jf.status = "failed";
          jf.error = e instanceof Error ? e.message : String(e);
        }
      }
      unitIndex = files.length;
      unitProgress = 0;
    }
    if (isCancelled()) throw new Cancelled();
    const failed = job.files.filter((f) => f.status === "failed").length;
    job.status = failed === job.files.length && !job.outputs.length && !job.texts.length ? "failed" : "done";
    if (job.status === "failed") job.error = job.files.find((f) => f.error)?.error;
    job.progress = 1;
  } catch (e) {
    if (e instanceof Cancelled || isCancelled()) {
      job.status = "cancelled";
      job.files.forEach((f) => f.status === "running" || f.status === "queued" ? (f.status = "cancelled") : 0);
    } else {
      job.status = "failed";
      job.error = e instanceof Error ? e.message : String(e);
      job.files.forEach((f) => (f.status === "running" ? ((f.status = "failed"), (f.error = job.error)) : 0));
    }
  } finally {
    cancelFlags.delete(job.id);
    for (const t of temps) await removeFile(t).catch(() => {});
    let total = 0;
    for (const o of job.outputs) total += await fileSize(o).catch(() => 0);
    job.outBytes = total;
    if (tool.summarize) {
      try {
        job.report = tool.summarize(job, opts);
      } catch (e) {
        job.notes.push(`Summary unavailable: ${e}`);
      }
    }
    job.endedAt = Date.now();
    job.statusText =
      job.status === "done" ? "Done" : job.status === "cancelled" ? "Cancelled" : "Failed";
    syncKeepAwake();
    if (job.status === "done" && settings.openWhenDone && job.outputs.length) reveal(job.outputs[0]).catch(() => {});
  }
}

/** Turn ffmpeg's stderr into one or two readable lines. */
export function friendlyFfmpegError(stderr: string) {
  const s = stderr || "";
  if (/No such file or directory/i.test(s)) return "The file could not be found.";
  if (/Invalid data found when processing input/i.test(s)) return "This file is damaged or not a supported format.";
  if (/does not contain any stream|Output file .* does not contain any stream/i.test(s))
    return "The file has no usable audio or video stream for this tool.";
  if (/Permission denied/i.test(s)) return "Windows denied access to the file (is it open in another program?).";
  if (/Cannot allocate memory|Out of memory/i.test(s)) return "Not enough memory. Try a shorter clip.";
  return lastLines(s, 2) || "The conversion failed.";
}

export const outName = (f: InFile, suffix: string, ext: string) => {
  const stem = f.name.replace(/\.[^.]+$/, "");
  return `${stem}${suffix}.${ext}`;
};

export { joinPath };
