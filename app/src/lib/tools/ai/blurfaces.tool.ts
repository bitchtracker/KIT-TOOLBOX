// Phase 4D 4.7: Blur Faces (local face detector via ONNX Runtime Web; never a cloud engine).
import BlurFacesTool from "../../../components/tools/ai/BlurFacesTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "blur-faces",
  name: "Auto Blur",
  desc: "Faces, license plates, people, text and screens: find them in photos and videos and blur, pixelate or black them out",
  cat: "AI Tools",
  icon: "shield",
  kind: "custom",
  component: BlurFacesTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "blurfaces",
  network: "none",
  networkNote: "Runs on your computer. Downloads each detector once on first use (faces 0.2 MB, people and screens 36 MB, license plates 36 MB). Nothing is ever uploaded.",
  keywords: "auto blur blur faces license plates number plates text people screens monitors anonymize anonymise privacy pixelate censor hide face video photo gdpr people",
  aliases: ["ai", "blur faces", "blur license plates", "blur plates", "blur text", "blur people", "blur screens", "redact video", "privacy blur", "face blur", "hide faces", "anonymize", "censor faces", "pixelate faces", "face detection"],
};

export default tool;
