// UI audit (Phase 5A, 1.1): opens every page and every tool through the real app (CDP, `tauri dev` with
// --remote-debugging-port=9333), screenshots each at the default window size, 960x640, 125 % and 150 %
// display scaling, and measures layout problems in the DOM.
//
// Usage: node scripts/ui-audit.mjs [--tag=before|after] [--only=<tool-id|category|page>[,..]] [--no-shots] [--no-loaded]
// Output: test/out/ui-audit/<tag>/report.md, report.json, shots/<viewport>/<page>.png, sheets/<category>-<viewport>.png
//
// Measured per element (see `MEASURE` below): button/pill text and icon centring (1 px tolerance), text clipped
// without an ellipsis or spilling out of its box, ellipsis without a tooltip, uneven heights of buttons/inputs
// in one row, label/control misalignment, off-token padding and radius on panels and cards, clipped tool panels
// and sideways overflow of the page.
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? true]; }));
const TAG = args.tag ?? "after";
const OUT = join(ROOT, "test", "out", "ui-audit", TAG);
const only = args.only ? String(args.only).split(",") : null;
const SHOTS = !args["no-shots"];
const LOADED = !args["no-loaded"];
const FIX = join(ROOT, "test", "fixtures");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const k = await connect();
const ev = k.evaluate;
const base = await ev(`({ w: innerWidth, h: innerHeight })`);
// Physical window size stays the same, so 125 % / 150 % scaling shrinks the CSS viewport (like Windows does).
const VIEWPORTS = [
  { name: "default", w: base.w, h: base.h, dsf: 1 },
  { name: "960x640", w: 960, h: 640, dsf: 1 },
  { name: "125pct", w: Math.round(base.w / 1.25), h: Math.round(base.h / 1.25), dsf: 1.25 },
  { name: "150pct", w: Math.round(base.w / 1.5), h: Math.round(base.h / 1.5), dsf: 1.5 },
];
async function setViewport(v) {
  await k.send("Emulation.setDeviceMetricsOverride", { width: v.w, height: v.h, deviceScaleFactor: v.dsf, mobile: false });
  await sleep(120);
}

// ---------------------------------------------------------------- in-page measurement
const MEASURE = String.raw`((rootSel) => {
  const ROOT = rootSel ? document.querySelector(rootSel) : document;
  if (!ROOT) return [];
  const TOL = 1.01;
  const issues = [];
  const vis = (el) => {
    if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const c = (typeof el.className === "string" ? el.className : "").trim().split(/\s+/).filter(Boolean).slice(0, 3).join(".");
    if (c) s += "." + c;
    const t = (el.textContent || el.getAttribute("aria-label") || el.title || "").replace(/\s+/g, " ").trim().slice(0, 40);
    return t ? s + ' "' + t + '"' : s;
  };
  const ctx = (el) => {
    const m = el.closest("main, aside, dialog, header, [role=dialog]");
    return m ? m.tagName.toLowerCase() : "";
  };
  const add = (type, el, extra) => issues.push({ type, el: desc(el), area: ctx(el), ...extra });
  const hasTip = (el) => {
    for (let e = el, i = 0; e && i < 4; e = e.parentElement, i++) if (e.getAttribute("title") || e.getAttribute("data-tip")) return true;
    return !!el.querySelector("[title]");
  };

  // union rect of an element's rendered content (text + icons), ignoring hidden / absolute children
  function contentBox(el) {
    let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity, textRect = null, iconRect = null, n = 0;
    const tu = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    const take = (r, kind) => {
      if (r.width <= 0 && r.height <= 0) return;
      L = Math.min(L, r.left); T = Math.min(T, r.top); R = Math.max(R, r.right); B = Math.max(B, r.bottom); n++;
      if (kind === "text") { tu.l = Math.min(tu.l, r.left); tu.t = Math.min(tu.t, r.top); tu.r = Math.max(tu.r, r.right); tu.b = Math.max(tu.b, r.bottom); textRect = { left: tu.l, top: tu.t, right: tu.r, bottom: tu.b }; }
      if (kind === "icon" && !iconRect) iconRect = r;
    };
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) {
          if (!c.textContent.trim()) continue;
          const rg = document.createRange();
          rg.selectNodeContents(c);
          const rs = rg.getClientRects();
          // union of the text node's line boxes
          let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
          // text clipped by an overflow:hidden ancestor (ellipsis, line clamp) only counts where it is visible
          const clips = [];
          for (let a = c.parentElement; a && a !== el.parentElement; a = a.parentElement) { const o = getComputedStyle(a); if (o.overflowX !== "visible" || o.overflowY !== "visible") clips.push(a.getBoundingClientRect()); }
          for (const q0 of rs) {
            let q = { left: q0.left, top: q0.top, right: q0.right, bottom: q0.bottom };
            for (const cr of clips) q = { left: Math.max(q.left, cr.left), top: Math.max(q.top, cr.top), right: Math.min(q.right, cr.right), bottom: Math.min(q.bottom, cr.bottom) };
            if (q.right <= q.left || q.bottom <= q.top) continue;
            l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
          }
          if (l !== Infinity) take({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t }, "text");
        } else if (c.nodeType === 1) {
          const cs = getComputedStyle(c);
          if (cs.display === "none" || cs.visibility === "hidden" || cs.position === "absolute" || cs.position === "fixed") continue;
          if (c.tagName === "svg" || c.tagName === "IMG" || c.tagName === "CANVAS") take(c.getBoundingClientRect(), "icon");
          else if (c.tagName === "INPUT" || c.tagName === "SELECT") take(c.getBoundingClientRect(), "other");
          else if (!c.firstChild && c.getBoundingClientRect().width > 0) take(c.getBoundingClientRect(), "icon"); // empty shape (dot, swatch)
          else walk(c);
        }
      }
    };
    walk(el);
    if (!n) return null;
    return { l: L, t: T, r: R, b: B, text: textRect, icon: iconRect };
  }

  // ---- 1. centring of buttons, pills, tabs
  const centreSel = "button, .primary, .outline, [role=button], .netpill, .aipill, [class*=pill], [class*=badge], [class*=chip]";
  const seen = new Set();
  for (const el of ROOT.querySelectorAll(centreSel)) {
    if (seen.has(el) || !vis(el)) continue;
    seen.add(el);
    if (el.closest("svg")) continue;
    const cs = getComputedStyle(el);
    const cb = contentBox(el);
    if (!cb) continue;
    const r = el.getBoundingClientRect();
    const cx = (cb.l + cb.r) / 2 - (r.left + r.right) / 2;
    const cy = (cb.t + cb.b) / 2 - (r.top + r.bottom) / 2;
    const centredX = (cs.display.includes("flex") && (cs.justifyContent === "center" || cs.justifyContent === "space-around" || cs.justifyContent === "space-evenly")) || (!cs.display.includes("flex") && cs.textAlign === "center");
    const fits = cb.r - cb.l <= r.width + 0.5;
    if (centredX && fits && Math.abs(cx) > TOL) add("btn-center-x", el, { dx: +cx.toFixed(2), dy: 0, w: Math.round(r.width), h: Math.round(r.height) });
    if (cb.b - cb.t <= r.height + 0.5 && Math.abs(cy) > TOL && !/start|baseline/.test(cs.alignItems)) add("btn-center-y", el, { dx: 0, dy: +cy.toFixed(2), w: Math.round(r.width), h: Math.round(r.height) });
    if (cb.text && cb.icon && !/start|baseline/.test(cs.alignItems) && Math.min(cb.icon.bottom, cb.text.bottom) - Math.max(cb.icon.top, cb.text.top) > 2) {
      const d = (cb.icon.top + cb.icon.bottom) / 2 - (cb.text.top + cb.text.bottom) / 2;
      if (Math.abs(d) > 1.5) add("icon-label-y", el, { dx: 0, dy: +d.toFixed(2), w: Math.round(r.width), h: Math.round(r.height) });
    }
  }

  // ---- 2. overflow / clipping / missing tooltips
  const ovSel = "button, .primary, .outline, [role=button], [class*=pill], [class*=badge], [class*=chip], h1, h2, h3, h4, label, legend, th, td, small, kbd, .sub, .cut, .tool b, .field, select, .seg, .line";
  const seenO = new Set();
  for (const el of ROOT.querySelectorAll(ovSel)) {
    if (seenO.has(el) || !vis(el)) continue;
    seenO.add(el);
    if (el.closest("svg")) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "inline" || cs.display === "contents") continue;
    const cw = el.clientWidth, ch = el.clientHeight, sw = el.scrollWidth, sh = el.scrollHeight;
    if (!cw || !ch) continue;
    const clampedLines = cs.webkitLineClamp && cs.webkitLineClamp !== "none";
    if (sw > cw + 1) {
      if (cs.overflowX === "hidden" || cs.overflowX === "clip") {
        if (cs.textOverflow === "ellipsis") { el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); if (!hasTip(el)) add("trunc-no-tooltip", el, { sw, cw }); }
        else if (el.children.length === 0 || cs.whiteSpace === "nowrap") add("overflow-clip", el, { sw, cw, axis: "x" });
      } else if (cs.overflowX === "visible") add("overflow-spill", el, { sw, cw, axis: "x" });
    }
    if (sh > ch + 1 && !clampedLines) {
      if (cs.overflowY === "hidden" || cs.overflowY === "clip") {
        if (cs.textOverflow !== "ellipsis" && !(el.tagName === "SELECT")) add("overflow-clip", el, { sw: sh, cw: ch, axis: "y" });
      } else if (cs.overflowY === "visible" && (el.tagName === "BUTTON" || /pill|badge|chip/.test(el.className))) add("overflow-spill", el, { sw: sh, cw: ch, axis: "y" });
    }
    if (clampedLines && sh > ch + 1 && (el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })), !hasTip(el))) add("trunc-no-tooltip", el, { sw: sh, cw: ch });
  }

  // ---- 3. uneven rows: buttons / inputs of different height on one line
  const ctl = "button, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]):not([type=color]), select";
  const parents = new Set();
  for (const el of ROOT.querySelectorAll(ctl)) if (el.parentElement) parents.add(el.parentElement);
  for (const p of parents) {
    const kids = [...p.children].filter((c) => c.matches(ctl) && vis(c) && getComputedStyle(c).position !== "absolute" && c.getBoundingClientRect().height <= 48 && !c.classList.contains("win") && c.getAttribute("role") !== "switch" && !c.parentElement.classList.contains("field"));
    if (kids.length < 2) continue;
    const rects = kids.map((c) => [c, c.getBoundingClientRect()]).sort((a, b) => a[1].top - b[1].top);
    const rows = [];
    for (const it of rects) {
      const row = rows.find((r) => Math.abs((r[0][1].top + r[0][1].bottom) / 2 - (it[1].top + it[1].bottom) / 2) < 5);
      if (row) row.push(it); else rows.push([it]);
    }
    for (const row of rows) {
      if (row.length < 2) continue;
      const hs = row.map((x) => x[1].height);
      // icon-only buttons form their own size class
      if (row.some((x) => x[0].classList.contains("icon")) && row.some((x) => !x[0].classList.contains("icon"))) { const a = row.filter((x) => !x[0].classList.contains("icon")); if (a.length < 2) continue; }
      if (Math.max(...hs) - Math.min(...hs) > 1.01) add("row-height", row[0][0], { heights: hs.map((h) => +h.toFixed(1)), items: row.map((x) => desc(x[0]).slice(0, 30)) });
    }
  }

  // ---- 4. label / control alignment (label text and its single control on one row)
  for (const lab of ROOT.querySelectorAll("label")) {
    if (!vis(lab)) continue;
    const cs = getComputedStyle(lab);
    if (!cs.display.includes("flex") && !cs.display.includes("grid")) continue;
    if (cs.flexDirection === "column") continue;
    const c = lab.querySelectorAll("input:not([type=checkbox]):not([type=radio]), select, textarea");
    if (c.length !== 1 || !vis(c[0])) continue;
    const cb = contentBox(lab);
    if (!cb || !cb.text) continue;
    const cr = c[0].getBoundingClientRect();
    if (c[0].tagName === "TEXTAREA") continue;
    if (cb.text.right > cr.left + 1) continue;
    const d = (cb.text.top + cb.text.bottom) / 2 - (cr.top + cr.bottom) / 2;
    if (Math.abs(d) > 2) add("label-align", lab, { dy: +d.toFixed(2) });
  }

  // ---- 5. spacing tokens on panels and cards
  const PADS = new Set([0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24]);
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;padding:var(--gutter);border-radius:var(--r)";
  document.body.append(probe);
  const gutter = Math.round(parseFloat(getComputedStyle(probe).paddingLeft));
  probe.remove();
  for (const el of ROOT.querySelectorAll(".panel, dialog, .tool, [class*=card]")) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    const pads = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => Math.round(parseFloat(v)));
    if (pads.some((p) => !PADS.has(p) && p !== gutter)) add("spacing-pad", el, { pads });
    const rad = parseFloat(cs.borderTopLeftRadius);
    if (rad && ![4, 6, 10].includes(Math.round(rad)) && rad < 99) add("spacing-radius", el, { radius: rad });
  }

  const hasBox = (e) => { if (!e) return false; const c = getComputedStyle(e); return parseFloat(c.borderTopWidth) > 0 || (c.backgroundColor !== "rgba(0, 0, 0, 0)" && e.tagName !== "BODY" && e.tagName !== "MAIN" && !e.classList.contains("ttool") && !e.classList.contains("pad")); };
  // ---- 5b. table cells that stopped being table cells (a global .sub/.flex rule on a td breaks the table), unstyled inputs
  for (const el of ROOT.querySelectorAll("td, th")) {
    if (!vis(el) && el.getClientRects().length) continue;
    const d = getComputedStyle(el).display;
    if (d !== "table-cell" && d !== "none") add("table-cell-display", el, { display: d });
  }
  for (const el of ROOT.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]):not([type=color]), textarea")) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    const bare = parseFloat(cs.borderTopWidth) === 0 && (cs.backgroundColor === "rgba(0, 0, 0, 0)" || cs.backgroundColor === "transparent");
    if (bare && !el.closest(".field, .seg, [class*=editor], [contenteditable]") && !hasBox(el.parentElement) && !hasBox(el.parentElement?.parentElement)) add("unstyled-input", el, { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) });
  }

  // ---- 6. panels shrunk below their content, sideways overflow
  const main = ROOT === document ? document.querySelector("main") : null;
  if (main) {
    for (const el of [main, ...main.querySelectorAll(".ttool, .ttool > section, .work, .work > *, .panel, .stack, .stack > *")]) {
      if (!vis(el)) continue;
      const cs = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === "visible") add("page-overflow-x", el, { sw: el.scrollWidth, cw: el.clientWidth });
      if (el.scrollHeight > el.clientHeight + 3 && (cs.overflowY === "hidden" || cs.overflowY === "clip")) add("panel-shrunk", el, { sw: el.scrollHeight, cw: el.clientHeight });
    }
  }
  if (ROOT === document && document.documentElement.scrollWidth > innerWidth + 1) issues.push({ type: "page-overflow-x", el: "html", area: "", sw: document.documentElement.scrollWidth, cw: innerWidth });
  // dedupe identical (type, el)
  const key = new Set();
  return issues.filter((i) => { const s = i.type + "|" + i.el + "|" + (i.axis ?? ""); if (key.has(s)) return false; key.add(s); return true; });
})`;

// ---------------------------------------------------------------- pages
const tools = await ev(`window.__kit.TOOLS.map((t) => ({ id: t.id, name: t.name, cat: t.cat, kind: t.kind, accept: t.accept ?? [], acceptsDrop: !!t.acceptsDrop }))`);
const cats = await ev(`["Video","Audio","Images","PDF","Documents","Files","AI Tools","Converters","Developer","System"]`);
const FIXTURE_BY_EXT = {
  mp4: "video1.mp4", mov: "clip3.mov", mp3: "audio1.mp3", wav: "audio2.wav", pdf: "doc.pdf",
  png: "text.png", jpg: "photo-rotated.jpg", jpeg: "photo-rotated.jpg", webp: "pic.webp", heic: "photo.heic", txt: "doc.txt",
};
function fixtureFor(t) {
  if (t.kind !== "file" && !t.acceptsDrop) return null;
  for (const e of t.accept) if (FIXTURE_BY_EXT[e] && existsSync(join(FIX, FIXTURE_BY_EXT[e]))) return join(FIX, FIXTURE_BY_EXT[e]);
  return null;
}

const pages = [];
pages.push({ id: "home-all", group: "Pages", label: "Home (All tools)", open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.nav.query = ""; s.nav.cat = "All"; s.nav.view = "home"; return true; })()` });
for (const c of cats) pages.push({ id: "home-" + c.toLowerCase().replace(/\s+/g, "-"), group: "Pages", label: "Category: " + c, open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.nav.query = ""; s.nav.cat = ${J(c)}; s.nav.view = "home"; return true; })()` });
pages.push({ id: "settings", group: "Pages", label: "Settings", open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.nav.view = "settings"; return true; })()` });
pages.push({ id: "keybinds", group: "Pages", label: "Keybinds", open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.nav.view = "keybinds"; return true; })()` });
pages.push({ id: "jobs-panel", group: "Pages", label: "Jobs panel", root: "dialog.drawer", open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.nav.cat = "All"; s.nav.view = "home"; s.ui.jobs = true; return true; })()` });
pages.push({ id: "palette", group: "Pages", label: "Command palette", root: "dialog", open: `(() => { const s = window.__kit.state; s.ui.jobs = false; s.nav.cat = "All"; s.nav.view = "home"; s.ui.palette = true; return true; })()` });
for (const t of tools) {
  pages.push({ id: t.id, group: t.cat, label: t.name, tool: t, open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.nav.view = "home"; return true; })()`, then: `(() => { window.__kit.state.openTool(${J(t.id)}); return true; })()` });
  const fx = LOADED ? fixtureFor(t) : null;
  if (fx) pages.push({ id: t.id + "--loaded", group: t.cat, label: t.name + " (file loaded)", tool: t, fixture: fx, open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.nav.view = "home"; return true; })()`, then: `(() => { window.__kit.state.openTool(${J(t.id)}); return true; })()` });
}
// the first-run setup: one page per step (the dialog is reopened and walked to the step with its own Next button)
for (const [i, name] of ["Welcome", "Updates", "DeepL", "AI models", "Cloud AI", "Done"].entries())
  pages.push({ id: `setup-${i + 1}`, group: "Setup", label: `First-run setup: ${name}`, root: "#setup", open: `(() => { const s = window.__kit.state; s.ui.palette = false; s.ui.jobs = false; s.ui.setup = false; return true; })()`, then: `(async () => { const s = window.__kit.state, w = (ms) => new Promise((r) => setTimeout(r, ms)); s.ui.setup = true; await w(250); for (let n = 0; n < ${i}; n++) { document.querySelector("#setup-next")?.click(); await w(160); } return true; })()` });
const selected = only ? pages.filter((p) => only.some((o) => p.id === o || p.id === o + "--loaded" || p.group.toLowerCase() === o.toLowerCase() || p.id.startsWith(o))) : pages;

// ---------------------------------------------------------------- run
mkdirSync(OUT, { recursive: true });
const results = [];
const slow = new Set(["startup-items", "uninstall-app", "wifi-passwords", "display-control", "storage-explorer", "system-info", "ports-processes", "env-vars", "hosts-editor"]);
for (const v of VIEWPORTS) mkdirSync(join(OUT, "shots", v.name), { recursive: true });

async function prepare(p) {
  await ev(p.open);
  await sleep(80);
  if (p.then) {
    await ev(p.then);
    await sleep(slow.has(p.id.replace("--loaded", "")) ? 1400 : 380);
  } else await sleep(300);
  if (p.fixture) {
    await ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(p.fixture)}] } })); return true; })()`);
    await sleep(1300);
  }
}

console.log(`auditing ${selected.length} pages x ${VIEWPORTS.length} viewports (${TAG})`);
let n = 0;
for (const p of selected) {
  n++;
  const rec = { id: p.id, group: p.group, label: p.label, viewports: {} };
  try {
    for (const v of VIEWPORTS) {
      await setViewport(v);
      await prepare(p);
      const issues = await ev(`${MEASURE}(${J(p.root ?? null)})`);
      let shot = null;
      if (SHOTS) {
        shot = join("shots", v.name, p.id.replace(/[^\w.-]+/g, "_") + ".png");
        await k.screenshot(join(OUT, shot));
      }
      rec.viewports[v.name] = { issues, shot };
    }
  } catch (e) {
    rec.error = String(e.message ?? e);
  }
  results.push(rec);
  if (n % 20 === 0) console.log(`  ${n}/${selected.length}`);
}
await k.send("Emulation.clearDeviceMetricsOverride");
await ev(`(() => { const s = window.__kit.state; s.ui.setup = false; s.ui.palette = false; s.ui.jobs = false; s.nav.view = "home"; s.nav.cat = "All"; return true; })()`);
k.close();

// ---------------------------------------------------------------- report
const TYPES = {
  "btn-center-x": "Text/icon not centred horizontally in button/pill",
  "btn-center-y": "Text/icon not centred vertically in button/pill",
  "icon-label-y": "Icon and label not vertically aligned",
  "overflow-clip": "Text clipped without an ellipsis",
  "overflow-spill": "Content spills out of its box",
  "trunc-no-tooltip": "Truncated with an ellipsis but no tooltip",
  "row-height": "Buttons/inputs in one row with different heights",
  "label-align": "Label not aligned with its control",
  "spacing-pad": "Padding off the spacing tokens",
  "spacing-radius": "Border radius off the radius tokens",
  "page-overflow-x": "Sideways overflow",
  "panel-shrunk": "Panel clipped below its content",
  "table-cell-display": "Table cell that is not display:table-cell (table layout broken)",
  "unstyled-input": "Input without border or background (invisible field)",
};
const SEVERE = ["btn-center-x", "btn-center-y", "icon-label-y", "overflow-clip", "overflow-spill", "page-overflow-x", "panel-shrunk"];
const counts = {}, perPage = new Map(), perType = {};
for (const r of results) {
  let total = 0;
  const seen = new Set();
  for (const [vn, vr] of Object.entries(r.viewports)) {
    for (const i of vr.issues) {
      const key = vn + "|" + i.type + "|" + i.el;
      if (seen.has(key)) continue;
      seen.add(key);
      counts[i.type] = (counts[i.type] ?? 0) + 1;
      (perType[i.type] ??= new Set()).add(r.id);
      total++;
    }
  }
  perPage.set(r.id, total);
}
const lines = [];
lines.push(`# UI audit (${TAG})`, "", `${new Date().toISOString()} | ${selected.length} pages | viewports: ${VIEWPORTS.map((v) => `${v.name} (${v.w}x${v.h} @${v.dsf})`).join(", ")}`, "");
lines.push("## Summary", "", "| Issue | Findings | Pages affected |", "|---|---:|---:|");
for (const t of Object.keys(TYPES)) lines.push(`| ${TYPES[t]} (\`${t}\`) | ${counts[t] ?? 0} | ${perType[t]?.size ?? 0} |`);
lines.push("", "Findings = distinct (viewport, element) pairs per page.", "");
const worst = [...perPage.entries()].filter(([, c]) => c).sort((a, b) => b[1] - a[1]).slice(0, 15);
lines.push("## Worst pages", "", "| Page | Findings |", "|---|---:|", ...worst.map(([id, c]) => `| ${id} | ${c} |`), "");
const errs = results.filter((r) => r.error);
if (errs.length) lines.push("## Pages that failed to audit", "", ...errs.map((r) => `- ${r.id}: ${r.error}`), "");
lines.push("## Details", "");
for (const r of results) {
  const rows = [];
  for (const [vn, vr] of Object.entries(r.viewports)) for (const i of vr.issues) rows.push([vn, i, vr.shot]);
  if (!rows.length) continue;
  lines.push(`### ${r.label} (\`${r.id}\`)`, "", "| Viewport | Issue | Element | Measured | Screenshot |", "|---|---|---|---|---|");
  for (const [vn, i, shot] of rows) {
    const m = [i.dx ? `dx ${i.dx}` : "", i.dy ? `dy ${i.dy}` : "", i.sw != null ? `${i.axis ?? "x"}: ${i.sw}>${i.cw}` : "", i.heights ? `heights ${i.heights.join("/")}` : "", i.pads ? `pad ${i.pads.join(" ")}` : "", i.radius ? `radius ${i.radius}` : "", i.w ? `${i.w}x${i.h}` : ""].filter(Boolean).join(", ");
    lines.push(`| ${vn} | ${i.type} | \`${String(i.el).replace(/\|/g, "/")}\`${i.area ? " (" + i.area + ")" : ""} | ${m} | ${shot ?? ""} |`);
  }
  lines.push("");
}
writeFileSync(join(OUT, "report.md"), lines.join("\n"));
writeFileSync(join(OUT, "report.json"), J({ tag: TAG, counts, severe: SEVERE.reduce((a, t) => a + (counts[t] ?? 0), 0), results }, null, 1));
console.log(`report: ${join(OUT, "report.md")}`);
for (const t of Object.keys(TYPES)) console.log(`  ${t.padEnd(18)} ${counts[t] ?? 0}`);
console.log(`severe (centring/overflow): ${SEVERE.reduce((a, t) => a + (counts[t] ?? 0), 0)}`);

// contact sheets (one per category and viewport)
if (SHOTS && !args["no-sheets"]) {
  const r = spawnSync("python", ["-X", "utf8", "-W", "ignore", join(ROOT, "scripts", "ui-audit-sheets.py"), OUT], { stdio: "inherit" });
  if (r.status) console.log("contact sheets failed");
}
