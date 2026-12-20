// Phase 4D 4.6: Remove Background (local segmentation model via ONNX Runtime Web).
import RemoveBgTool from "../../../components/tools/ai/RemoveBgTool.svelte";
import type { ToolDef } from "../../types";

const tool: ToolDef = {
  id: "remove-background",
  name: "Remove Background",
  desc: "Cut the subject out of a photo: transparent, a new colour, a blurred background or another picture",
  cat: "AI Tools",
  icon: "Images",
  kind: "custom",
  component: RemoveBgTool,
  acceptsDrop: true,
  ai: true,
  aiTask: "removebg",
  network: "none",
  networkNote: "Runs on your computer. Downloads the model once on first use.",
  keywords: "remove background cutout cut out transparent png subject isolate erase backdrop green screen portrait product photo sticker",
  aliases: ["ai", "background remover", "bg remover", "cutout", "transparent background", "remove bg", "erase background"],
};

export default tool;
