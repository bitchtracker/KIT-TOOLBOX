// Catalog of the built-in local models Kit can download on first use (Phase 4D, section 4.0).
// Nothing here is bundled. Every entry lists its licence; `commercialOk: false` models are never a default.
import type { AiTask } from "./ai";

export interface ModelFileDef {
  name: string;
  url: string;
  /** lowercase hex SHA-256 (verified after download) */
  sha256?: string;
  /** unpack this .zip into the model folder */
  unzip?: boolean;
}

export interface ModelDef {
  id: string;
  name: string;
  task: AiTask;
  /** total download size in bytes */
  bytes: number;
  license: string;
  licenseUrl?: string;
  /** false: licence forbids commercial use (never a default) */
  commercialOk: boolean;
  files: ModelFileDef[];
  note?: string;
}

const WHISPER = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
const whisper = (id: string, name: string, file: string, bytes: number, sha256: string, note?: string): ModelDef => ({
  id, name, task: "transcribe", bytes, license: "MIT (OpenAI Whisper weights, ggml conversion by whisper.cpp)", licenseUrl: "https://github.com/openai/whisper/blob/main/LICENSE",
  commercialOk: true, files: [{ name: file, url: WHISPER + file, sha256 }], note,
});

export const MODELS: ModelDef[] = [
  whisper("whisper-tiny", "Whisper tiny", "ggml-tiny.bin", 77_691_713, "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21", "Fastest, roughly right for clear speech."),
  whisper("whisper-base", "Whisper base", "ggml-base.bin", 147_951_465, "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", "Good speed/accuracy balance for short clips."),
  whisper("whisper-small", "Whisper small", "ggml-small.bin", 487_601_967, "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", "Solid accuracy on a CPU."),
  whisper("whisper-medium", "Whisper medium", "ggml-medium.bin", 1_533_763_059, "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208", "Accurate, slow without a GPU."),
  whisper("whisper-large-v3-turbo", "Whisper large-v3-turbo", "ggml-large-v3-turbo.bin", 1_624_555_275, "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69", "Near large-v3 accuracy at much higher speed."),
  whisper("whisper-large-v3", "Whisper large-v3", "ggml-large-v3.bin", 3_095_033_483, "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2", "Best accuracy; needs a GPU to be practical."),
];

export const modelById = (id: string) => MODELS.find((m) => m.id === id);

export function formatBytes(n: number): string {
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(n >= 100 << 20 ? 0 : 1)} MB`;
  if (n >= 1 << 10) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
