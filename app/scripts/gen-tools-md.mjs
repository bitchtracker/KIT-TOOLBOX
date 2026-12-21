// Regenerate ../TOOLS.md from the tool registry sources (parsed with the TypeScript compiler; the
// registry modules import Svelte components, so they can't be imported directly by Node here).
// Usage: node scripts/gen-tools-md.mjs
import fs from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";

const APP = resolve(import.meta.dirname, "..");
const OUT = resolve(APP, "..", "TOOLS.md");
const CATEGORIES = ["Video", "Audio", "Images", "PDF", "Documents", "Files", "AI Tools", "Converters", "Developer", "System"];

const files = ["video", "media2", "audio", "images", "pdf", "docs", "files", "p2b", "index"];
const scopes = new Map();

function parseFile(name) {
  const path = join(APP, "src", "lib", "tools", `${name}.ts`);
  const src = fs.readFileSync(path, "utf8");
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true);
  const vars = new Map();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) vars.set(d.name.text, d.initializer);
    }
  }
  scopes.set(name, vars);
  return sf;
}
const sfs = new Map(files.map((f) => [f, parseFile(f)]));

function propString(obj, key) {
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    if (!ts.isIdentifier(p.name) || p.name.text !== key) continue;
    const init = p.initializer;
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) return init.text;
    if (ts.isArrayLiteralExpression(init)) return "[]";
    return init.getText();
  }
  return undefined;
}

function evalArray(file, expr, depth = 0) {
  if (depth > 10) throw new Error("spread recursion");
  if (!ts.isArrayLiteralExpression(expr)) return [];
  const out = [];
  for (const el of expr.elements) {
    if (ts.isSpreadElement(el)) {
      if (ts.isIdentifier(el.expression)) out.push(...evalArray(file, scopes.get(file).get(el.expression.text), depth + 1));
    } else if (ts.isObjectLiteralExpression(el)) {
      const id = propString(el, "id");
      const name = propString(el, "name");
      const desc = propString(el, "desc");
      const cat = propString(el, "cat");
      const network = propString(el, "network") ?? "none";
      if (id && name && cat) out.push({ id, name, desc, cat, network });
    }
  }
  return out;
}

// tools/ai/*.tool.ts: each file declares ToolDef objects (or arrays) as top-level consts.
function aiTools() {
  const dir = join(APP, "src", "lib", "tools", "ai");
  const out = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".tool.ts")).sort()) {
    const src = fs.readFileSync(join(dir, f), "utf8");
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true);
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        if (!init) continue;
        const arr = ts.isArrayLiteralExpression(init) ? init : ts.factory.createArrayLiteralExpression([init]);
        for (const el of arr.elements) {
          if (!ts.isObjectLiteralExpression(el)) continue;
          const id = propString(el, "id"), name = propString(el, "name"), cat = propString(el, "cat");
          if (id && name && cat) out.push({ id, name, desc: propString(el, "desc"), cat, network: propString(el, "network") ?? "none" });
        }
      }
    }
  }
  return out;
}
const v = (file, name) => evalArray(file, scopes.get(file).get(name));
const media2 = v("media2", "mediaTools2");
const ALL = [
  ...v("video", "videoTools"),
  ...media2.filter((t) => t.cat === "Video"),
  ...v("audio", "audioTools"),
  ...v("images", "imageTools"),
  ...media2.filter((t) => t.cat !== "Video"),
  ...v("pdf", "pdfTools"),
  ...v("docs", "docTools"),
  ...v("files", "fileTools"),
  ...v("p2b", "p2bTools"),
  ...v("index", "customTools"),
  ...aiTools(),
];
const TOOLS = ALL.map((t, i) => [t, i])
  .sort((a, b) => CATEGORIES.indexOf(a[0].cat) - CATEGORIES.indexOf(b[0].cat) || a[1] - b[1])
  .map(([t]) => t);
if (TOOLS.some((t) => !CATEGORIES.includes(t.cat))) throw new Error("unknown category");
if (TOOLS.every((t) => !t.network)) throw new Error("no network values found");

const esc = (s) => String(s ?? "").replace(/\|/g, "\\|");
const counts = CATEGORIES.map((c) => [c, TOOLS.filter((t) => t.cat === c).length]);
const marker = (n) => (n === "required" ? "**Uses Internet**" : n === "optional" ? "Internet optional" : "");
let md = `# Kit: all tools\n\nEvery tool in Kit, grouped by the sidebar categories. Generated from the tool registry in \`app/src/lib/tools/\` (version 0.19.0: ${TOOLS.length} tools) by \`app/scripts/gen-tools-md.mjs\`.\n\n**Uses Internet** = needs the internet; **Internet optional** = works offline, with online features. Everything else runs fully offline.\n\n| Category | Tools |\n|---|---|\n`;
for (const [c, n] of counts) md += `| [${c}](#${c.toLowerCase().replace(/ /g, "-")}) | ${n} |\n`;
md += `| **Total** | **${TOOLS.length}** |\n`;
for (const c of CATEGORIES) {
  const list = TOOLS.filter((t) => t.cat === c);
  if (!list.length) continue;
  md += `\n## ${c}\n\n| Tool | What it does | Network |\n|---|---|---|\n`;
  for (const t of list) md += `| **${esc(t.name)}** | ${esc(t.desc)} | ${marker(t.network)} |\n`;
}
fs.writeFileSync(OUT, md);
console.log(`wrote ${OUT} (${TOOLS.length} tools)`);
for (const [c, n] of counts) console.log(`  ${c}: ${n}`);
