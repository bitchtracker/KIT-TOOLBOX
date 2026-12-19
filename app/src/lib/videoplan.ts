// Pure planning helpers for video compression (used by the tool and its live preview).
export const COMPRESS_CRF: Record<string, { h264: number; h265: number }> = {
  small: { h264: 29, h265: 31 },
  balanced: { h264: 25, h265: 27 },
  high: { h264: 21, h265: 23 },
};

export function compressCrf(quality: string, h265: boolean): number {
  const c = COMPRESS_CRF[quality] ?? COMPRESS_CRF.balanced;
  return h265 ? c.h265 : c.h264;
}

export function maxResFilter(dispW: number, dispH: number, maxRes: number): string | null {
  if (!maxRes) return null;
  const short = Math.min(dispW, dispH);
  if (short <= maxRes) return null;
  return dispW >= dispH ? `scale=-2:${maxRes}` : `scale=${maxRes}:-2`;
}

export interface TargetSizePlan {
  mb: number;
  audioK: number;
  totalK: number;
  videoK: number;
  cap: number;
  vf: string[];
}

/** Target-size bitrate plan: 1 MB = 1,000,000 bytes, 4% container overhead, automatic resolution cap. */
export function targetSizePlan(mb: number, duration: number, audioK: number, dispW: number, dispH: number): TargetSizePlan {
  const totalK = (mb * 1e6 * 8 * 0.96) / 1000 / duration;
  const videoK = Math.floor(totalK - audioK);
  if (videoK < 60) {
    throw new Error(`This video is too long to fit in ${mb} MB with watchable quality (${Math.round(totalK)} kb/s available). Trim it first or pick a bigger size.`);
  }
  const short = Math.min(dispW, dispH);
  const cap = videoK < 400 ? 360 : videoK < 900 ? 480 : videoK < 2000 ? 720 : videoK < 4500 ? 1080 : 0;
  const vf = cap && short > cap ? [dispW >= dispH ? `scale=-2:${cap}` : `scale=${cap}:-2`] : [];
  return { mb, audioK, totalK, videoK, cap, vf };
}

/** Preview sample window: `length` seconds starting about 40% into the clip. */
export function sampleWindow(duration: number, length = 5, percent = 0.4): { start: number; length: number } {
  if (!(duration > 0)) return { start: 0, length: 0 };
  const len = Math.max(0.1, Math.min(length, duration));
  const start = Math.max(0, Math.min(duration - len, duration * percent));
  return { start: Math.round(start * 100) / 100, length: Math.round(len * 100) / 100 };
}

/** Estimated full-file size from a short re-encoded sample (bitrate × duration), ±15%. */
export function estimateFromSample(sampleBytes: number, sampleSeconds: number, fullDuration: number): { bytes: number; low: number; high: number } {
  if (!(sampleBytes > 0) || !(sampleSeconds > 0) || !(fullDuration > 0)) return { bytes: 0, low: 0, high: 0 };
  const bytes = Math.round((sampleBytes / sampleSeconds) * fullDuration);
  return { bytes, low: Math.round(bytes * 0.85), high: Math.round(bytes * 1.15) };
}
