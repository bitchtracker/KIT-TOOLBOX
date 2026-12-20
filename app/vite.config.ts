import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**", "**/test/**"] } },
  // onnxruntime-web: use the build without the embedded wasm loader. src/lib/onnx.ts points the runtime at its .mjs/.wasm
  // (imported with `?url`, so they are served in dev and emitted as hashed assets by `vite build`); esbuild must not pre-bundle it.
  resolve: { alias: { "onnxruntime-web/webgpu": fileURLToPath(new URL("./node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs", import.meta.url)) } },
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  // the ONNX worker loads onnxruntime-web with a dynamic import, which needs ES module workers (all workers here are `type: "module"`)
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
