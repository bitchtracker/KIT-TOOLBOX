import SummarizeTool from "../../../components/tools/ai/SummarizeTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "summarize",
  name: "Summarize",
  desc: "Summarize a text, document or transcript with your own LLM server or cloud provider",
  cat: "AI Tools",
  icon: "sparkle",
  kind: "custom",
  component: SummarizeTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "summarize",
  network: "optional",
  networkNote: "Runs on your LLM server; a cloud provider or a server on another machine gets your text",
  keywords: "summary summarise summarize tldr abstract shorten key points takeaways action items minutes transcript document pdf docx txt markdown llm kobold ollama lm studio",
  aliases: ["ai", "tldr", "summary", "summarise", "shorten text", "key points", "meeting notes"],
};
export default tool;
