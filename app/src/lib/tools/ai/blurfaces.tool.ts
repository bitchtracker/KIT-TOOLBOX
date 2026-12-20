// Phase 4D 4.7: Blur Faces (local face detector via ONNX Runtime Web; never a cloud engine).
import BlurFacesTool from "../../../components/tools/ai/BlurFacesTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "blur-faces",
  name: "Blur Faces",
  desc: "Find faces in photos and videos and blur, pixelate or black them out",
  cat: "AI Tools",
  icon: "shield",
  kind: "custom",
  component: BlurFacesTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "blurfaces",
  network: "none",
  networkNote: "Runs on your computer. Downloads the face detector once on first use. Nothing is ever uploaded.",
  keywords: "blur faces anonymize anonymise privacy pixelate censor hide face video photo gdpr people",
  aliases: ["ai", "face blur", "hide faces", "anonymize", "censor faces", "pixelate faces", "face detection", "blur people"],
};

export default tool;
