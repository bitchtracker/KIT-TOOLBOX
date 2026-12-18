// Phase 2B test: PDF editors (organize, crop, sign, forms, redact) and image editors (markup, beautify),
// run through the real app's code, verified independently with PyMuPDF / PIL.
// Needs `tauri dev` with --remote-debugging-port=9333. Usage: node scripts/p2b-test.mjs [filter]
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FX = join(ROOT, "test", "fixtures");
const P2 = (n) => join(FX, "phase2 & more", n);
const OUT = join(ROOT, "test", "out");
const filter = process.argv[2];
const J = JSON.stringify;
const k = await connect();
const ev = k.evaluate;
const py = (code) => execFileSync("python", ["-W", "ignore", "-c", code]).toString().trim();
const pyj = (code) => JSON.parse(py(code).split(/\r?\n/).pop()); // MuPDF may print warnings first
const assert = (c, m) => { if (!c) throw new Error(m); };
const near = (a, b, t) => Math.abs(a - b) <= t;
const prevRoot = await ev(`(() => { const s = window.__kit.state.settings; const p = s.outputRoot; s.outputRoot = ${J(OUT)}; return p; })()`);

/** run `body` (async JS using E = editors, I = imaging) in the app and return its result */
const app = (body) => ev(`(async () => { const E = window.__kit.editors, I = window.__kit.imaging; ${body} })()`);
/** red rectangle bbox (normalized, as displayed) on a page rendered by PyMuPDF */
const redBox = (pdf, pageIdx) => pyj(`
import fitz, json
d=fitz.open(r'''${pdf}'''); p=d[${pageIdx}]; pm=p.get_pixmap(dpi=40)
w,h,s,n=pm.width,pm.height,pm.samples,pm.n
xs=[];ys=[]
for y in range(h):
  for x in range(w):
    i=(y*w+x)*n
    if s[i]>200 and s[i+1]<60 and s[i+2]<60: xs.append(x); ys.append(y)
print(json.dumps(None if not xs else {"x":min(xs)/w,"y":min(ys)/h,"w":(max(xs)-min(xs))/w,"h":(max(ys)-min(ys))/h}))`);

const tests = {
  async "organize-pdf"() {
    const out = await app(`
      const b = await E.buildPdf(${J([P2("rotated & more.pdf"), join(FX, "doc.pdf")])}, [{ src: 1, index: 0, rotate: 0 }, { src: 0, index: 2, rotate: 90 }, { src: 0, index: 1, rotate: 90 }]);
      return E.savePdfBytes("organize test.pdf", b);`);
    const r = pyj(`import fitz,json; d=fitz.open(r'''${out}'''); print(json.dumps({"n":len(d),"rot":[p.rotation for p in d],"t0":d[0].get_text()[:40],"t1":d[1].get_text()}))`);
    assert(r.n === 3 && J(r.rot) === J([0, 90, 180]) && /Kit PDF text test/.test(r.t0) && /Page 3/.test(r.t1), J(r));
  },
  async "crop-pdf"() {
    const out = await app(`return E.savePdfBytes("crop test.pdf", await E.cropPdf(${J(P2("rotated & more.pdf"))}, { x: 0.05, y: 0.05, w: 0.5, h: 0.4 }, [1, 2]));`);
    const r = pyj(`import fitz,json; d=fitz.open(r'''${out}'''); print(json.dumps([[p.rect.width,p.rect.height] for p in d]))`);
    // page 1: 595x842 portrait; page 2 is displayed rotated (842x595); page 3 untouched
    assert(near(r[0][0], 297.5, 2) && near(r[0][1], 336.8, 2) && near(r[1][0], 421, 2) && near(r[1][1], 238, 2) && near(r[2][0], 595, 1), J(r));
    const t = pyj(`import fitz,json; d=fitz.open(r'''${out}'''); print(json.dumps(d[0].get_text()))`);
    assert(/Page 1 top-left/.test(t), "text inside the crop area should remain: " + t);
  },
  async "sign-pdf"() {
    const target = { x: 0.55, y: 0.75, w: 0.3, h: 0.1 };
    const out = await app(`
      const c = document.createElement("canvas"); c.width = 300; c.height = 100;
      const x = c.getContext("2d"); x.fillStyle = "#ff0000"; x.fillRect(0, 0, 300, 100);
      const t = await E.trimmedPng(c);
      const st = [1, 2].map((page) => ({ page, ...${J(target)}, png: t.png }));
      return E.savePdfBytes("sign test.pdf", await E.stampPdf(${J(P2("rotated & more.pdf"))}, st));`);
    for (const pg of [0, 1]) {
      const b = redBox(out, pg);
      assert(b && near(b.x, target.x, 0.03) && near(b.y, target.y, 0.03) && near(b.w, target.w, 0.04) && near(b.h, target.h, 0.04), `page ${pg + 1} (rotation ${pg ? 90 : 0}): signature at ${J(b)}, expected ${J(target)}`);
    }
  },
  async "fill-pdf-form"() {
    const fields = await app(`return E.listFields(${J(P2("Anmeldung – Formular.pdf"))});`);
    assert(fields.map((f) => `${f.name}:${f.type}`).join(",") === "Vorname:text,Nachname:text,Land:dropdown,Einverstanden:checkbox" && fields[2].options.includes("Österreich"), J(fields));
    const values = { Vorname: "Jürgen", Nachname: "Groß-Weiß", Land: "Österreich", Einverstanden: true };
    const [open, flat] = await app(`
      const v = ${J(values)};
      return [await E.savePdfBytes("form open.pdf", await E.fillForm(${J(P2("Anmeldung – Formular.pdf"))}, v, false)),
              await E.savePdfBytes("form flat.pdf", await E.fillForm(${J(P2("Anmeldung – Formular.pdf"))}, v, true))];`);
    const r1 = pyj(`import fitz,json; d=fitz.open(r'''${open}'''); print(json.dumps({w.field_name: w.field_value for w in d[0].widgets()}))`);
    assert(r1.Vorname === "Jürgen" && r1.Nachname === "Groß-Weiß" && r1.Land === "Österreich" && ["On", "Yes", true].includes(r1.Einverstanden), J(r1));
    const r2 = pyj(`import fitz,json; d=fitz.open(r'''${flat}'''); print(json.dumps({"widgets": len(list(d[0].widgets())), "text": d[0].get_text()}))`);
    assert(r2.widgets === 0 && /Jürgen/.test(r2.text) && /Groß-Weiß/.test(r2.text) && /Österreich/.test(r2.text), J(r2));
  },
  async "redact-pdf"() {
    const out = await app(`
      const doc = await E.loadPdfJs(${J(P2("Rechnung (privat).pdf"))});
      const hits = [...await E.findText(doc, "anna.mueller@example.com"), ...await E.findText(doc, E.REDACT_PRESETS.iban.re), ...await E.findText(doc, "Müller")];
      if (hits.length !== 3) throw new Error("expected 3 hits, got " + JSON.stringify(hits.map(h => h.text)));
      const r = await E.redactPdf(${J(P2("Rechnung (privat).pdf"))}, hits);
      return E.savePdfBytes("redact test.pdf", r.bytes);`);
    const r = pyj(`
import fitz,json
d=fitz.open(r'''${out}''')
raw=open(r'''${out}''','rb').read()
print(json.dumps({"p1": d[0].get_text(), "p2": d[1].get_text(), "meta": d.metadata, "raw": (b"mueller" in raw) or (b"DE89" in raw)}))`);
    assert(!/mueller|DE89|Müller/.test(r.p1) && /Seite zwei bleibt/.test(r.p2) && !r.raw && !/Anna/.test(J(r.meta)), J({ p1: r.p1, p2: r.p2, meta: r.meta, raw: r.raw }));
    // the email area must actually be black in the rendered page
    const dark = Number(py(`
import fitz
d=fitz.open(r'''${out}'''); pm=d[0].get_pixmap(dpi=72)
# email text sits at x 100..260, y ~100..112 (pt)
s=[pm.pixel(x,106) for x in range(96,232,4)]  # email spans x 93..233, y 98..113 (from search_for on the original)
print(sum(1 for p in s if max(p)<40)/len(s))`).split(/\r?\n/).pop());
    assert(dark > 0.9, `email area not black (${dark})`);
  },
  async "image-redact-markup"() {
    const out = await app(`
      const img = await I.loadImagePath(${J(join(FX, "photo-rotated.jpg"))});
      const c = document.createElement("canvas");
      I.renderMarkup(c, img, [{ kind: "redact", x1: 100, y1: 100, x2: 500, y2: 300, color: "#000", width: 4 }, { kind: "pixelate", x1: 100, y1: 600, x2: 700, y2: 900, color: "#000", width: 4 }, { kind: "arrow", x1: 800, y1: 1200, x2: 1000, y2: 1400, color: "#ff3b30", width: 8 }]);
      return I.saveCanvas(c, "markup test", "jpg");`);
    const r = pyj(`
from PIL import Image; import json
im=Image.open(r'''${out}'''); px=im.convert("RGB").load()
print(json.dumps({"size": im.size, "exif": len(im.getexif()), "black": all(max(px[x,y])<20 for x in range(110,490,20) for y in range(110,290,20))}))`);
    // the original is 1200x1600 after applying its EXIF rotation; output must be upright and metadata-free
    assert(J(r.size) === J([1200, 1600]) && r.exif === 0 && r.black, J(r));
  },
  async "beautify"() {
    const out = await app(`
      const img = await I.loadImagePath(${J(join(FX, "logo-alpha.png"))});
      const c = document.createElement("canvas");
      I.renderBeautify(c, img, { padding: 10, background: "#336699", radius: 12, shadow: 50, frame: "dark", aspect: "16:9", scale: 1 });
      return I.saveCanvas(c, "beautify test", "png");`);
    const r = pyj(`
from PIL import Image; import json
im=Image.open(r'''${out}''').convert("RGB"); w,h=im.size
print(json.dumps({"w":w,"h":h,"corner":im.getpixel((2,2))}))`);
    assert(near(r.w / r.h, 16 / 9, 0.01) && J(r.corner) === J([51, 102, 153]), J(r));
  },
};

let pass = 0, fail = 0;
for (const [name, fn] of Object.entries(tests)) {
  if (filter && !name.includes(filter)) continue;
  try {
    await fn();
    pass++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${String(e.message).slice(0, 900)}`);
  }
}
await ev(`(() => { window.__kit.state.settings.outputRoot = ${J(prevRoot)}; return true; })()`);
console.log(`\n${pass} passed, ${fail} failed`);
k.close();
process.exit(fail ? 1 : 0);
