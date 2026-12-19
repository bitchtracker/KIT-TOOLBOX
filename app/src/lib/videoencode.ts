// Video encoding helpers shared by jobs, previews and the screen recorder.
import { bitrateArgs, cpuEncoder, qualityArgs, type ResolvedEncoder, type VideoCodec } from "./encodermap";
import { chooseEncoder } from "./encoder.svelte";
import type { RunCtx } from "./types";

/** Encoder args for a constant-quality encode using the resolved encoder. */
export function qualityCodecArgs(enc: ResolvedEncoder, crf: number, preset = "medium"): string[] {
  return qualityArgs(enc.id, enc.codec, crf, preset);
}

/** Encoder args for a bitrate-targeted encode using the resolved encoder. */
export function bitrateCodecArgs(enc: ResolvedEncoder, videoK: number, preset = "medium"): string[] {
  return bitrateArgs(enc.id, enc.codec, videoK, preset);
}

/** Hardware decoding (`-hwaccel auto`) helps GPU encodes; only for simple single-input commands and the
 *  GPU failure path retries the same command on CPU without it. */
function withHwAccel(args: string[]): string[] {
  if (args.filter((a) => a === "-i").length !== 1 || args.includes("-hwaccel")) return args;
  const i = args.indexOf("-i");
  return [...args.slice(0, i), "-hwaccel", "auto", ...args.slice(i)];
}

function noteEncoder(ctx: RunCtx, opts: Record<string, any>, enc: ResolvedEncoder) {
  if (!opts.__encoderNoted) {
    opts.__encoderNoted = true;
    ctx.note(`Encoder: ${enc.label}`);
  }
}

/**
 * Run one video encode with the chosen encoder (per-tool override → Settings → Auto).
 * If a GPU encode fails, the same command is rebuilt for CPU once and a small notice is shown.
 */
export async function runVideoEncode(
  ctx: RunCtx,
  opts: Record<string, any>,
  wantedCodec: VideoCodec,
  makeArgs: (enc: ResolvedEncoder) => string[],
  durationSec?: number,
  range?: [number, number],
): Promise<ResolvedEncoder> {
  const enc = await chooseEncoder(opts.encoder, wantedCodec);
  noteEncoder(ctx, opts, enc);
  if (enc.gpu) {
    try {
      await ctx.ffmpeg(withHwAccel(makeArgs(enc)), durationSec, range);
      return enc;
    } catch (e) {
      if (ctx.isCancelled()) throw e;
      const cpu = cpuEncoder(enc.codec);
      ctx.note(`GPU encoding failed (${enc.label}); retried on CPU.`);
      opts.__encoderNoted = true;
      ctx.note(`Encoder: ${cpu.label}`);
      await ctx.ffmpeg(makeArgs(cpu), durationSec, range);
      return cpu;
    }
  }
  await ctx.ffmpeg(makeArgs(enc), durationSec, range);
  return enc;
}

/** Same fallback wrapper for a manual sequence of ffmpeg calls (e.g. two-pass / retry loops). */
export async function withCpuFallback<T>(ctx: RunCtx, enc: ResolvedEncoder, run: (e: ResolvedEncoder) => Promise<T>): Promise<{ enc: ResolvedEncoder; value: T }> {
  if (!enc.gpu) return { enc, value: await run(enc) };
  try {
    return { enc, value: await run(enc) };
  } catch (e) {
    if (ctx.isCancelled()) throw e;
    const cpu = cpuEncoder(enc.codec);
    ctx.note(`GPU encoding failed (${enc.label}); retried on CPU.`);
    return { enc: cpu, value: await run(cpu) };
  }
}
