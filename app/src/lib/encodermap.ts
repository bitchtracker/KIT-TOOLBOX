// Hardware video encoder detection data + argument/quality mapping (pure; unit-testable).
export type VideoCodec = "h264" | "hevc" | "av1";
export type EncoderFamily = "cpu" | "nvenc" | "qsv" | "amf";

export interface DetectedEncoder {
  id: string;
  label: string;
  codec: VideoCodec;
  vendor: "nvidia" | "intel" | "amd";
}

export interface EncoderInfo {
  driver: string;
  encoders: DetectedEncoder[];
  tested_at: number;
}

export interface ResolvedEncoder {
  /** ffmpeg encoder name, or "cpu" */
  id: string;
  codec: VideoCodec;
  label: string;
  family: EncoderFamily;
  gpu: boolean;
}

export const ENCODER_CANDIDATES: DetectedEncoder[] = [
  { id: "h264_nvenc", label: "NVIDIA NVENC H.264", codec: "h264", vendor: "nvidia" },
  { id: "hevc_nvenc", label: "NVIDIA NVENC H.265", codec: "hevc", vendor: "nvidia" },
  { id: "av1_nvenc", label: "NVIDIA NVENC AV1", codec: "av1", vendor: "nvidia" },
  { id: "h264_qsv", label: "Intel Quick Sync H.264", codec: "h264", vendor: "intel" },
  { id: "hevc_qsv", label: "Intel Quick Sync H.265", codec: "hevc", vendor: "intel" },
  { id: "av1_qsv", label: "Intel Quick Sync AV1", codec: "av1", vendor: "intel" },
  { id: "h264_amf", label: "AMD AMF H.264", codec: "h264", vendor: "amd" },
  { id: "hevc_amf", label: "AMD AMF H.265", codec: "hevc", vendor: "amd" },
  { id: "av1_amf", label: "AMD AMF AV1", codec: "av1", vendor: "amd" },
];

export function familyOf(id: string): EncoderFamily {
  if (id === "cpu") return "cpu";
  if (id.endsWith("_nvenc")) return "nvenc";
  if (id.endsWith("_qsv")) return "qsv";
  if (id.endsWith("_amf")) return "amf";
  return "cpu";
}

export const cpuEncoder = (codec: VideoCodec): ResolvedEncoder => ({
  id: "cpu",
  codec,
  label: codec === "h264" ? "CPU (x264)" : codec === "hevc" ? "CPU (x265)" : "CPU (SVT-AV1)",
  family: "cpu",
  gpu: false,
});

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));

/**
 * Kit's quality values are x264/x265-style CRF numbers. Map them to each encoder's own quality
 * control so the visual quality is close (numbers are not meant to be equal):
 * NVENC `-cq` is shifted down by 1, Intel QSV `-global_quality` and AMD AMF `-qp_i/-qp_p` take the CRF scale directly.
 */
export function mappedQuality(family: EncoderFamily, codec: VideoCodec, crf: number): number {
  const max = codec === "av1" ? 63 : 51;
  if (family === "nvenc") return clamp(crf - 1, 1, max);
  return clamp(crf, 1, max);
}

function nvencPreset(preset: string): string {
  if (["ultrafast", "superfast", "veryfast"].includes(preset)) return "p1";
  if (preset === "faster") return "p3";
  if (preset === "fast") return "p4";
  if (preset === "slow") return "p6";
  if (preset === "slower" || preset === "veryslow") return "p7";
  return "p5";
}

function qsvPreset(preset: string): string {
  if (["ultrafast", "superfast", "veryfast"].includes(preset)) return "veryfast";
  if (preset === "faster" || preset === "fast") return "faster";
  if (preset === "slow") return "slow";
  if (preset === "slower") return "slower";
  if (preset === "veryslow") return "veryslow";
  return "medium";
}

function amfQuality(preset: string): string {
  if (["ultrafast", "superfast", "veryfast"].includes(preset)) return "speed";
  if (["slow", "slower", "veryslow"].includes(preset)) return "quality";
  return "balanced";
}

const hevcTag = (codec: VideoCodec) => (codec === "hevc" ? ["-tag:v", "hvc1"] : []);

/** Constant-quality encoder arguments for CPU or a GPU encoder id. */
export function qualityArgs(id: string, codec: VideoCodec, crf: number, preset = "medium"): string[] {
  const family = familyOf(id);
  if (family === "cpu") {
    if (codec === "hevc") {
      return ["-c:v", "libx265", "-preset", preset, "-crf", String(crf), "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-x265-params", "log-level=error"];
    }
    if (codec === "av1") return ["-c:v", "libsvtav1", "-crf", String(crf), "-preset", "6", "-pix_fmt", "yuv420p"];
    return ["-c:v", "libx264", "-preset", preset, "-crf", String(crf), "-pix_fmt", "yuv420p"];
  }
  const q = mappedQuality(family, codec, crf);
  if (family === "nvenc") {
    return ["-c:v", id, "-preset", nvencPreset(preset), "-tune", "hq", "-rc", "vbr", "-cq", String(q), "-b:v", "0", "-pix_fmt", "yuv420p", ...hevcTag(codec)];
  }
  if (family === "qsv") {
    return ["-c:v", id, "-preset", qsvPreset(preset), "-global_quality", String(q), "-pix_fmt", "yuv420p", ...hevcTag(codec)];
  }
  return ["-c:v", id, "-quality", amfQuality(preset), "-rc", "cqp", "-qp_i", String(q), "-qp_p", String(q), "-pix_fmt", "yuv420p", ...hevcTag(codec)];
}

/** Bitrate-targeted VBR arguments (used for target-size mode on GPU encoders). */
export function bitrateArgs(id: string, codec: VideoCodec, videoK: number, preset = "medium"): string[] {
  const family = familyOf(id);
  const k = Math.max(1, Math.round(videoK));
  const max = `${Math.round(k * 1.5)}k`;
  const buf = `${k * 2}k`;
  if (family === "cpu") {
    // Single-pass fallback only (the CPU target-size path uses the old two-pass x264/ libx265 logic).
    if (codec === "hevc") return ["-c:v", "libx265", "-preset", preset, "-b:v", `${k}k`, "-maxrate", max, "-bufsize", buf, "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-x265-params", "log-level=error"];
    if (codec === "av1") return ["-c:v", "libsvtav1", "-preset", "6", "-b:v", `${k}k`, "-maxrate", max, "-bufsize", buf, "-pix_fmt", "yuv420p"];
    return ["-c:v", "libx264", "-preset", preset, "-b:v", `${k}k`, "-maxrate", max, "-bufsize", buf, "-pix_fmt", "yuv420p"];
  }
  if (family === "nvenc") {
    return ["-c:v", id, "-preset", nvencPreset(preset), "-tune", "hq", "-rc", "vbr", "-b:v", `${k}k`, "-maxrate", max, "-bufsize", buf, "-pix_fmt", "yuv420p", ...hevcTag(codec)];
  }
  if (family === "qsv") {
    return ["-c:v", id, "-preset", qsvPreset(preset), "-b:v", `${k}k`, "-maxrate", max, "-bufsize", buf, "-pix_fmt", "yuv420p", ...hevcTag(codec)];
  }
  return ["-c:v", id, "-quality", amfQuality(preset), "-rc", "vbr_peak", "-b:v", `${k}k`, "-maxrate", max, "-bufsize", buf, "-pix_fmt", "yuv420p", ...hevcTag(codec)];
}

/**
 * Pick the encoder for a tool. `toolChoice` is the per-tool override ("settings" = follow Settings,
 * "auto", "cpu", or a detected encoder id). `globalChoice` is Settings → Video → Encoder.
 */
export function resolveEncoder(encoders: DetectedEncoder[], toolChoice: string | undefined, globalChoice: string | undefined, wantedCodec: VideoCodec): ResolvedEncoder {
  const choice = !toolChoice || toolChoice === "settings" ? (globalChoice || "auto") : toolChoice;
  if (choice === "cpu") return cpuEncoder(wantedCodec);
  const list = encoders ?? [];
  if (choice && choice !== "auto") {
    const e = list.find((x) => x.id === choice);
    if (e) return { id: e.id, codec: e.codec, label: e.label, family: familyOf(e.id), gpu: true };
  }
  const vendorOrder = ["nvidia", "intel", "amd"];
  const best = list
    .filter((e) => e.codec === wantedCodec)
    .sort((a, b) => vendorOrder.indexOf(a.vendor) - vendorOrder.indexOf(b.vendor))[0];
  if (best) return { id: best.id, codec: best.codec, label: best.label, family: familyOf(best.id), gpu: true };
  return cpuEncoder(wantedCodec);
}
