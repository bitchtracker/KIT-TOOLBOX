import TtsTool from "../../../components/tools/ai/TtsTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "text-to-speech",
  name: "Text to Speech",
  desc: "Read text, documents or subtitles aloud and save MP3, M4A or WAV",
  cat: "AI Tools",
  icon: "volume",
  kind: "custom",
  component: TtsTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "tts",
  keywords: "tts speak voice narrate read aloud voiceover audio piper srt subtitles",
  network: "optional",
  networkNote: "Piper downloads its engine and the chosen voice once; Windows voices never need the internet. Text is never sent anywhere.",
  aliases: ["ai", "tts", "voice", "narration", "read aloud", "speech"],
  note: "SRT files can be timed: each cue starts at its subtitle time.",
};

export default tool;
