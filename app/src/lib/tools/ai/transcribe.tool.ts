// Phase 4D 4.1: Transcribe (whisper.cpp locally, or an OpenAI-compatible cloud endpoint).
import TranscribeTool from "../../../components/tools/ai/TranscribeTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "transcribe",
  name: "Transcribe",
  desc: "Turn speech in audio or video into text and subtitles, on your computer",
  cat: "AI Tools",
  icon: "wave",
  kind: "custom",
  component: TranscribeTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "transcribe",
  network: "none",
  networkNote: "Runs on your computer. Downloads the speech model once on first use.",
  keywords: "speech to text transcript subtitles srt vtt whisper captions dictation meeting interview podcast record microphone",
  aliases: ["ai", "whisper", "speech to text", "subtitles", "captions", "transcription", "dictate", "voice to text"],
};

export default tool;
