import { hashFile, writeText, newProcId } from "../backend";
import type { ToolDef } from "../types";

export const fileTools: ToolDef[] = [
  {
    id: "hash-files",
    name: "Hash Files",
    desc: "MD5, SHA-1, SHA-256 and SHA-512 checksums, and check them",
    cat: "Files",
    icon: "hash",
    kind: "file",
    accept: ["*"],
    batch: "each",
    keywords: "checksum md5 sha256 verify integrity crc",
    options: [
      { key: "sha256", label: "SHA-256", type: "switch", default: true },
      { key: "md5", label: "MD5", type: "switch", default: true },
      { key: "sha1", label: "SHA-1", type: "switch", default: false },
      { key: "sha512", label: "SHA-512", type: "switch", default: false },
      { key: "crc32", label: "CRC32", type: "switch", default: false },
      { key: "expected", label: "Compare with", type: "text", default: "", placeholder: "paste an expected checksum (optional)" },
      { key: "save", label: "Save results as .txt", type: "switch", default: false },
    ],
    validate: (_f, o) => (["sha256", "md5", "sha1", "sha512", "crc32"].some((k) => o[k]) ? null : "Pick at least one algorithm."),
    async runEach(f, ctx) {
      const algos = ["md5", "sha1", "sha256", "sha512", "crc32"].filter((k) => ctx.opts[k]);
      const res = await hashFile(newProcId("hash"), f.path, algos);
      const expected = String(ctx.opts.expected ?? "").trim().toLowerCase();
      const lines = Object.entries(res).map(([k, v]) => `${k.padEnd(8)} ${v}`);
      if (expected) {
        const hit = Object.entries(res).find(([, v]) => v.toLowerCase() === expected);
        lines.push(hit ? `✓ Matches the expected ${hit[0]}` : "✗ Does NOT match the expected checksum");
      }
      ctx.addText(f.name, lines.join("\n"));
      if (ctx.opts.save) {
        const out = await ctx.out(`${f.name}.checksums.txt`);
        await writeText(out, `${f.name}\n${lines.join("\n")}\n`);
        ctx.addOutput(out);
      }
    },
    network: "none",
    aliases: [],
  },
];
