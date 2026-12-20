import AskDocTool from "../../../components/tools/ai/AskDocTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "ask-document",
  name: "Ask a Document",
  desc: "Chat with your PDF, Word and text files; answers cite the page they come from",
  cat: "AI Tools",
  icon: "sparkle",
  kind: "custom",
  component: AskDocTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "ask",
  network: "optional",
  networkNote: "Runs on your LLM server; a cloud provider or a server on another machine gets the relevant passages",
  keywords: "ask question chat document pdf docx txt markdown rag search answer cite citation llm kobold ollama lm studio embeddings bm25 knowledge",
  aliases: ["ai", "chat with pdf", "ask pdf", "document chat", "question answering", "rag", "chatpdf"],
};
export default tool;
