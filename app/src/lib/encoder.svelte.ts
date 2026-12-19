// Reactive frontend bridge for hardware encoder detection + the per-tool Encoder option.
import { invoke } from "@tauri-apps/api/core";
import { settings } from "./state.svelte";
import { cpuEncoder, resolveEncoder, type DetectedEncoder, type EncoderInfo, type ResolvedEncoder, type VideoCodec } from "./encodermap";
import type { Opt } from "./types";

export const encoderState = $state<{ info: EncoderInfo | null; loading: boolean; error: string }>({
  info: null,
  loading: false,
  error: "",
});

let inflight: Promise<EncoderInfo | null> | null = null;

export async function loadEncoders(force = false): Promise<EncoderInfo | null> {
  if (inflight && !force) return inflight;
  encoderState.loading = true;
  encoderState.error = "";
  const p = invoke<EncoderInfo>("video_encoders", { force })
    .then((info) => {
      encoderState.info = info;
      return info;
    })
    .catch((e) => {
      encoderState.error = String(e);
      return encoderState.info;
    })
    .finally(() => {
      encoderState.loading = false;
      inflight = null;
    });
  inflight = p;
  return p;
}

export async function ensureEncoders(): Promise<EncoderInfo | null> {
  if (encoderState.info) return encoderState.info;
  return loadEncoders(false);
}

export async function chooseEncoder(toolChoice: string | undefined, codec: VideoCodec): Promise<ResolvedEncoder> {
  const info = await ensureEncoders();
  const list: DetectedEncoder[] = info?.encoders ?? [];
  return resolveEncoder(list, toolChoice ?? "settings", settings.videoEncoder || "auto", codec);
}

export { cpuEncoder };

/** The "Encoder" dropdown shown in video tools' options (hidden on machines without a working GPU encoder). */
export function encoderOption(): Opt {
  const base = { key: "encoder", label: "Encoder", type: "select" as const, default: "settings" };
  return {
    ...base,
    get choices() {
      const out = [
        { value: "settings", label: "Use Settings" },
        { value: "auto", label: "Auto (GPU if available)" },
        { value: "cpu", label: "CPU only" },
      ];
      for (const e of encoderState.info?.encoders ?? []) out.push({ value: e.id, label: e.label });
      return out;
    },
    get help() {
      return "GPU encodes are much faster but usually a bit larger at the same quality. For the smallest file, use CPU.";
    },
    show: () => (encoderState.info?.encoders.length ?? 0) > 0,
  };
}
