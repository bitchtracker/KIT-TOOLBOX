import type { ModelDef } from "../aimodels";

const WHISPER = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
const whisper = (id: string, name: string, file: string, bytes: number, sha256: string, note?: string): ModelDef => ({
  id, name, task: "transcribe", bytes, license: "MIT (OpenAI Whisper weights, ggml conversion by whisper.cpp)", licenseUrl: "https://github.com/openai/whisper/blob/main/LICENSE",
  commercialOk: true, files: [{ name: file, url: WHISPER + file, sha256 }], note,
});

export const models: ModelDef[] = [
  whisper("whisper-tiny", "Whisper tiny", "ggml-tiny.bin", 77_691_713, "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21", "Fastest, roughly right for clear speech."),
  whisper("whisper-base", "Whisper base", "ggml-base.bin", 147_951_465, "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", "Good speed/accuracy balance for short clips."),
  whisper("whisper-small", "Whisper small", "ggml-small.bin", 487_601_967, "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", "Solid accuracy on a CPU."),
  whisper("whisper-medium", "Whisper medium", "ggml-medium.bin", 1_533_763_059, "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208", "Accurate, slow without a GPU."),
  whisper("whisper-large-v3-turbo", "Whisper large-v3-turbo", "ggml-large-v3-turbo.bin", 1_624_555_275, "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69", "Near large-v3 accuracy at much higher speed."),
  whisper("whisper-large-v3", "Whisper large-v3", "ggml-large-v3.bin", 3_095_033_483, "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2", "Best accuracy; needs a GPU to be practical."),
];


const WCPP = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/";
/** whisper.cpp Windows engine packs (release b5907). `Release\\whisper-cli.exe` inside the pack is what Transcribe runs. */
export const ENGINE_CPU = "whisper-cpp-cpu";
export const ENGINE_CUDA = "whisper-cpp-cuda";
export const ENGINE_EXE = "Release/whisper-cli.exe";

models.push(
  {
    id: ENGINE_CPU, name: "whisper.cpp engine (CPU)", task: "transcribe", bytes: 9_168_428, license: "MIT (whisper.cpp, ggml-org)", licenseUrl: "https://github.com/ggml-org/whisper.cpp/blob/master/LICENSE",
    commercialOk: true, files: [{ name: "whisper-bin-x64.zip", url: WCPP + "whisper-bin-x64.zip", sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b", unzip: true }],
    note: "The program that runs the Whisper models on your CPU (release b5907, 64-bit Windows).",
  },
  {
    id: ENGINE_CUDA, name: "whisper.cpp engine (NVIDIA GPU, CUDA 12.4)", task: "transcribe", bytes: 735_571_214, license: "MIT (whisper.cpp); bundled NVIDIA CUDA runtime libraries under the NVIDIA CUDA Toolkit EULA", licenseUrl: "https://github.com/ggml-org/whisper.cpp/blob/master/LICENSE",
    commercialOk: true, files: [{ name: "whisper-bin-win-cuda-12.4.0-x64.zip", url: WCPP + "whisper-bin-win-cuda-12.4.0-x64.zip", sha256: "34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039", unzip: true }],
    note: "Optional and large (over 700 MB). Needs an NVIDIA graphics card with a current driver. Not tested by Kit's own test suite.",
  },
);

export const licenses = [
  { id: "whisper", title: "Whisper models", text: "OpenAI Whisper weights (MIT), converted to ggml by whisper.cpp (MIT). Downloaded on first use from huggingface.co/ggerganov/whisper.cpp." },
  { id: "whispercpp", title: "whisper.cpp engine", text: "whisper.cpp by Georgi Gerganov and contributors, MIT licence (github.com/ggml-org/whisper.cpp). The optional NVIDIA GPU pack also contains NVIDIA CUDA runtime libraries (cudart, cuBLAS), redistributed under the NVIDIA CUDA Toolkit licence agreement. Downloaded on first use from github.com." },
];
