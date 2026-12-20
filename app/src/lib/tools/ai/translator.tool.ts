import TranslatorTool from "../../../components/tools/ai/TranslatorTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "translator",
  name: "Translator",
  desc: "Translate text, subtitles, Markdown and documents with DeepL, keeping timings, tags and layout",
  cat: "AI Tools",
  icon: "globe",
  kind: "custom",
  component: TranslatorTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "translate",
  network: "required",
  networkNote: "Your text and files are sent to DeepL with your own API key",
  keywords: "translate translation deepl language subtitles srt vtt ass docx pptx pdf html markdown glossary formality german french spanish english japanese",
  aliases: ["ai", "deepl", "translate", "translation", "translate subtitles", "subtitle translator", "language"],
};
export default tool;
