<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import JobView from "../JobView.svelte";
  import Options from "../Options.svelte";
  import { engines, listDir, readText, removeFile, runCapture, writeText } from "../../lib/backend";
  import { vttToTranscript } from "../../lib/subtitles";
  import { jobs, startJob } from "../../lib/jobs.svelte";
  import { fmtTime } from "../../lib/media";
  import { rememberOptions, toast, toolState } from "../../lib/state.svelte";
  import type { InFile, Opt, ToolDef } from "../../lib/types";

  let { tool }: { tool: ToolDef } = $props();

  // One component, three tools: videos, subtitles/transcripts, thumbnails.
  const mode: "video" | "subs" | "thumb" = tool.id === "youtube-subtitles" ? "subs" : tool.id === "youtube-thumbnail" ? "thumb" : "video";
  const videoOptions: Opt[] = [
    { key: "quality", label: "Quality", type: "seg", default: "best", choices: [
      { value: "best", label: "Best" }, { value: "1080", label: "1080p" }, { value: "720", label: "720p" },
      { value: "480", label: "480p" }, { value: "audio", label: "Audio only" }] },
    { key: "vformat", label: "Format", type: "seg", default: "mp4", show: (o) => o.quality !== "audio", choices: [
      { value: "mp4", label: "MP4 – plays everywhere" }, { value: "any", label: "Highest quality (MP4/MKV)" }],
      help: "MP4 prefers H.264, which most sites only offer up to 1080p." },
    { key: "aformat", label: "Format", type: "seg", default: "mp3", show: (o) => o.quality === "audio", choices: [
      { value: "mp3", label: "MP3" }, { value: "m4a", label: "M4A" }, { value: "best", label: "Original" }] },
    { key: "playlist", label: "Download the whole playlist", type: "switch", default: false, help: "Only matters for playlist links." },
  ];
  const subsOptions: Opt[] = [
    { key: "langs", label: "Languages", type: "text", default: "en,de", placeholder: "en,de", help: "Language codes, comma-separated. \"all\" for every language." },
    { key: "auto", label: "Include auto-generated captions", type: "switch", default: true, help: "Used when the video has no subtitles written by a person." },
    { key: "sformat", label: "Save as", type: "seg", default: "srt", choices: [
      { value: "srt", label: "SRT" }, { value: "vtt", label: "VTT" }, { value: "txt", label: "Transcript (plain text)" }] },
    { key: "playlist", label: "Whole playlist", type: "switch", default: false },
  ];
  const thumbOptions: Opt[] = [
    { key: "tformat", label: "Save as", type: "seg", default: "jpg", choices: [{ value: "jpg", label: "JPG" }, { value: "png", label: "PNG" }, { value: "orig", label: "Original (often WebP)" }] },
    { key: "playlist", label: "Whole playlist", type: "switch", default: false },
  ];
  const options: Opt[] = mode === "subs" ? subsOptions : mode === "thumb" ? thumbOptions : videoOptions;
  const def: ToolDef = { ...tool, options };
  const st = toolState(def);
  let urlText = $state((st.opts.urls as string) ?? "");
  const job = $derived(st.jobId ? jobs.find((j) => j.id === st.jobId) : undefined);

  const urls = $derived(urlText.split(/\s+/).map((u) => u.trim()).filter((u) => /^https?:\/\/\S+$/i.test(u)));
  let info = $state<{ title: string; duration: number; uploader: string; thumb: string; heights: number[] } | null>(null);
  let fetching = $state(false);
  let fetchError = $state("");

  async function fetchInfo() {
    if (!urls.length) return;
    fetching = true;
    fetchError = "";
    info = null;
    try {
      const r = await runCapture("yt-dlp", ["-J", "--no-warnings", "--no-playlist", "--ignore-config", urls[0]]);
      if (r.code !== 0) throw new Error((r.stderr.match(/ERROR: (.*)/)?.[1] ?? r.stderr.trim().split("\n").pop()) || "Could not read this link");
      const j = JSON.parse(r.stdout);
      const heights = [...new Set<number>((j.formats ?? []).map((f: any) => f.height).filter((h: any) => typeof h === "number"))].sort((a, b) => b - a);
      info = { title: j.title ?? urls[0], duration: j.duration ?? 0, uploader: j.uploader ?? j.channel ?? j.extractor_key ?? "", thumb: j.thumbnail ?? "", heights };
    } catch (e) {
      fetchError = e instanceof Error ? e.message : String(e);
    } finally {
      fetching = false;
    }
  }

  function formatArgs(o: Record<string, any>): string[] {
    if (mode === "subs") {
      const langs = String(o.langs || "en").replace(/\s+/g, "").split(",").filter(Boolean).map((l) => (l === "all" ? "all,-live_chat" : `${l}.*,${l}`)).join(",");
      return ["--skip-download", "--force-overwrites", "--write-subs", ...(o.auto ? ["--write-auto-subs"] : []), "--sub-langs", langs,
        "--sub-format", "vtt/srt/best", ...(o.sformat === "srt" ? ["--convert-subs", "srt"] : o.sformat === "vtt" ? ["--convert-subs", "vtt"] : [])];
    }
    if (mode === "thumb") return ["--skip-download", "--force-overwrites", "--write-thumbnail", ...(o.tformat === "orig" ? [] : ["--convert-thumbnails", o.tformat])];
    if (o.quality === "audio") {
      if (o.aformat === "mp3") return ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"];
      if (o.aformat === "m4a") return ["-f", "ba[ext=m4a]/ba/b", "-x", "--audio-format", "m4a"];
      return ["-f", "ba/b", "-x"];
    }
    const res = o.quality === "best" ? "" : `res:${o.quality}`;
    if (o.vformat === "mp4") return ["-f", "bv*+ba/b", "-S", ["vcodec:h264", res, "acodec:m4a"].filter(Boolean).join(","), "--merge-output-format", "mp4"];
    return ["-f", "bv*+ba/b", ...(res ? ["-S", res] : []), "--merge-output-format", "mp4/mkv"];
  }

  let starting = $state(false);
  async function start() {
    if (!urls.length) {
      toast("Paste a link first.");
      return;
    }
    if (starting) return;
    starting = true;
    try {
      await beginDownload();
    } catch (e) {
      toast(String(e));
    } finally {
      starting = false;
    }
  }
  async function beginDownload() {
    rememberOptions(def, st.opts);
    const bin = (await engines()).ffmpeg_dir; // the FFmpeg that runs now (updated or bundled)
    const opts = $state.snapshot(st.opts);
    const runner: ToolDef = {
      ...def,
      kind: "file",
      batch: "all",
      async runAll(files, ctx) {
        for (let i = 0; i < files.length; i++) {
          const url = files[i].path;
          ctx.status(files.length > 1 ? `${i + 1} of ${files.length}: ${url}` : url);
          const outputs: string[] = [];
          let lastErr = "";
          const before = new Set((await listDir(ctx.outDir).catch(() => [])).map((e) => e.name));
          const started = Date.now() - 2000;
          const r = await ctx.exec("yt-dlp", [
            "--newline", "--no-colors", "--ignore-config", "--no-mtime", "--progress",
            "--ffmpeg-location", bin, "-P", ctx.outDir, "-o", "%(title).150B [%(id)s].%(ext)s",
            "--print", "after_move:filepath",
            "--progress-template", "download:KITPROG %(progress._percent_str)s|%(info.title).90s",
            ...formatArgs(opts), opts.playlist ? "--yes-playlist" : "--no-playlist", url,
          ], (line, stream) => {
            const m = /^KITPROG\s+([\d.]+)%\|(.*)$/.exec(line.trim());
            if (m) {
              ctx.progress((i + Number(m[1]) / 100) / files.length);
              if (m[2]) ctx.status(m[2]);
            } else if (stream === "out" && /^[A-Za-z]:\\/.test(line.trim())) outputs.push(line.trim());
            else if (/^ERROR:/.test(line)) lastErr = line.replace(/^ERROR:\s*/, "");
          });
          if (mode !== "video") {
            // subtitles/thumbnails aren't reported by --print after_move: find the new files instead
            for (const e of await listDir(ctx.outDir)) {
              if (e.is_dir || (before.has(e.name) && e.modified < started) || /\.(part|ytdl|temp)$/i.test(e.name)) continue;
              if (mode === "subs" && opts.sformat === "txt" && /\.vtt$/i.test(e.name)) {
                const txt = e.path.replace(/\.vtt$/i, ".txt");
                await writeText(txt, vttToTranscript(await readText(e.path)));
                await removeFile(e.path);
                outputs.push(txt);
              } else outputs.push(e.path);
            }
            if (!outputs.length && r.code === 0) lastErr = mode === "subs" ? "No subtitles in these languages. Try other language codes or turn on auto-generated captions." : "This link has no thumbnail.";
          }
          outputs.forEach((o) => ctx.addOutput(o));
          if (!outputs.length && (r.code !== 0 || mode !== "video")) throw new Error(lastErr || "The download failed. Try updating yt-dlp in Settings.");
          if (r.code !== 0) ctx.note(`Some items failed: ${lastErr}`);
        }
      },
    };
    const files: InFile[] = urls.map((u, i) => ({ path: u, name: i === 0 && info ? info.title : u, size: 0 }));
    st.jobId = startJob(runner, files, opts).id;
  }

  function newJob() {
    st.jobId = "";
    urlText = "";
    info = null;
  }

  $effect(() => {
    st.opts.urls = urlText;
  });
</script>

<ToolHeader />
{#if job}
  <JobView {job} onNew={newJob} />
{:else}
  <div class="scroll pad">
    <div class="work">
      <section class="stack">
        <label for="url">Links <small>one or more (separate with spaces), from YouTube, X, TikTok, Instagram, Vimeo and many more</small></label>
        <div class="flex">
          <div class="field grow">
            <Icon name="link" />
            <input id="url" placeholder="https://…" bind:value={urlText}
              onkeydown={(e) => { if (e.key === "Enter") fetchInfo(); }}
              onpaste={() => setTimeout(fetchInfo, 30)} spellcheck="false" autocomplete="off" />
          </div>
          <button class="outline" disabled={!urls.length || fetching} onclick={fetchInfo}>{fetching ? "Checking…" : "Check link"}</button>
        </div>
        {#if fetchError}<small class="err">{fetchError}</small>{/if}
        {#if info}
          <div class="panel flex">
            {#if info.thumb}<img class="thumb" src={info.thumb} alt="" referrerpolicy="no-referrer" />{:else}<div class="thumb"><Icon name="play" /></div>{/if}
            <div class="grow">
              <h2 class="cut">{info.title}</h2>
              <small>{info.uploader}{info.duration ? ` · ${fmtTime(info.duration)}` : ""}{info.heights.length ? ` · up to ${info.heights[0]}p` : ""}</small>
            </div>
          </div>
        {/if}
        <small>{mode === "video" ? "Only download videos you have the right to save. " : ""}Files go straight to your output folder.</small>
      </section>
      <section class="panel options">
        <h2>Options</h2>
        <Options options={options} values={st.opts} />
      </section>
    </div>
  </div>
  <footer>
    <div class="flex grow"><Icon name="Download" /><span>{urls.length} link{urls.length === 1 ? "" : "s"}</span></div>
    <button class="primary" disabled={!urls.length || starting} onclick={start}>{mode === "subs" ? "Get subtitles" : mode === "thumb" ? "Get thumbnail" : "Download"} <Icon name="play" size={13} /></button>
  </footer>
{/if}

<style>
  .err {
    color: var(--rose);
  }
  img.thumb {
    object-fit: cover;
  }
  label small {
    display: block;
    margin-top: 2px;
  }
</style>
