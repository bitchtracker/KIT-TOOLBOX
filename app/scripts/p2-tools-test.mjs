// UI test for the Phase 2 interactive tools (text/dev tools + file tools), driven through the real app.
// Needs `tauri dev` with --remote-debugging-port=9333. Usage: node scripts/p2-tools-test.mjs [filter]
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const WORK = join(ROOT, "test", "out", "p2 files & tests");
const filter = process.argv[2];
const k = await connect();
const ev = k.evaluate;
const OUT = join(ROOT, "test", "out");
const prevRoot = await useTestSettings(k, OUT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(250);
}
const set = (sel, value) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error(${J("no " + sel)});
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${J(value)}); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
const click = (sel) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error(${J("no element " + sel)}); el.click(); return true; })()`);
const clickText = (text, scope = "main") => ev(`(() => { const b = [...document.querySelectorAll(${J(scope + " button")})].find((b) => b.textContent.trim() === ${J(text)}); if (!b) throw new Error(${J("no button " + text)}); b.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${J(sel)})?.textContent ?? ""`);
const value = (sel) => ev(`document.querySelector(${J(sel)})?.value ?? ""`);
const all = (sel) => ev(`[...document.querySelectorAll(${J(sel)})].map((e) => e.textContent.trim())`);
const drop = (paths) => ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(paths)} } })); return true; })()`);
async function waitFor(expr, ms = 15000) {
  for (let t = 0; t < ms; t += 100) { if (await ev(expr)) return; await sleep(100); }
  throw new Error("timeout: " + expr);
}
const assert = (c, m) => { if (!c) throw new Error(m); };
const b64url = (o) => Buffer.from(typeof o === "string" ? o : J(o)).toString("base64url");

const tests = {
  async "word-counter"() {
    await open("word-counter");
    await set("main textarea", "Hallo Welt. Das ist ein Satz! Und noch einer?\n\nNeuer Absatz mit Grüßen.");
    const w = await text('[data-k="words"]'), s = await text('[data-k="sentences"]');
    assert(w === "13" && s === "4", `words ${w}, sentences ${s}`);
  },
  async "case-converter"() {
    await open("case-converter");
    await set("main textarea", "the lord of the rings\nmyVariableName");
    const out = async (m) => { await click(`[data-mode="${m}"]`); await sleep(50); return value("main textarea[readonly]"); };
    const t = await out("title"), sn = await out("snake"), cc = await out("camel"), k2 = await out("constant");
    assert(t === "The Lord of the Rings\nMyvariablename" && sn === "the_lord_of_the_rings\nmy_variable_name" && cc === "theLordOfTheRings\nmyVariableName" && k2 === "THE_LORD_OF_THE_RINGS\nMY_VARIABLE_NAME", J({ t, sn, cc, k2 }));
  },
  async "jwt-decoder"() {
    await open("jwt-decoder");
    const header = b64url({ alg: "HS256", typ: "JWT" });
    const payload = b64url({ sub: "1234", name: "Anna Grüße", iat: 1700000000, exp: 1700003600 });
    const sig = createHmac("sha256", "kit-secret").update(`${header}.${payload}`).digest("base64url");
    await set("main textarea", `Bearer ${header}.${payload}.${sig}`);
    await sleep(100);
    const st = await text("#jwt-status"), pl = await text("#jwt-payload");
    assert(/Expired/.test(st) && /Anna Grüße/.test(pl), `${st} | ${pl}`);
    const secret = "main .panel textarea";
    await set(secret, "kit-secret"); await click("#jwt-verify"); await waitFor(`!!document.querySelector("#jwt-verify-result")`);
    const ok = await text("#jwt-verify-result");
    await set(secret, "wrong"); await click("#jwt-verify"); await waitFor(`!!document.querySelector("#jwt-verify-result")`);
    const bad = await text("#jwt-verify-result");
    assert(/verified/.test(ok) && /NOT match/.test(bad), `${ok} | ${bad}`);
  },
  async timestamp() {
    await open("timestamp");
    await set("#ts-input", "1766000000");
    const iso = await text('[data-row="ISO 8601 (UTC)"]'), ms = await text('[data-row="Unix milliseconds"]');
    await set("#ts-input", "2026-12-18T12:00:00Z");
    const s = await text('[data-row="Unix seconds"]');
    assert(iso === new Date(1766000000000).toISOString() && ms === "1766000000000" && s === String(Date.parse("2026-12-18T12:00:00Z") / 1000), J({ iso, ms, s }));
  },
  async "text-diff"() {
    await open("text-diff");
    await set("#diff-a", "eins\nzwei\ndrei\n");
    await set("#diff-b", "eins\n2\ndrei\nvier\n");
    await sleep(800); // the diff runs in a worker
    const st = await text("#diff-stats");
    const ins = await all("#diff-out ins"), del = await all("#diff-out del");
    assert(/\+2/.test(st) && /−1/.test(st) && ins.join("|") === "2|vier" && del.join("|") === "zwei", `${st} ins=${ins} del=${del}`);
  },
  async "regex-tester"() {
    await open("regex-tester");
    await set("#re-pattern", "(?<user>\\w+)@(\\w+)\\.com");
    await set("main textarea", "anna@example.com, ben@test.com, nope@x.org");
    await sleep(800); // matching runs in a worker after a short debounce
    const n = await text("#re-count");
    await clickText("Replace", "main label") .catch(() => ev(`(() => { [...document.querySelectorAll("main label")].find(l => /Replace/.test(l.textContent)).querySelector("input").click(); return true; })()`));
    await sleep(80);
    await set('main input[placeholder^="Replacement"]', "$<user> at $2");
    await sleep(800);
    const r = await text("#re-replaced");
    assert(n === "2" && r === "anna at example, ben at test, nope@x.org", `count ${n}, replaced "${r}"`);
  },
  async "clean-links"() {
    await open("clean-links");
    await set("#cl-input", "Siehe https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fp%3Fid%3D5%26utm_source%3Dnews&sa=D und https://www.amazon.de/Tolles-Produkt/dp/B0ABCDEFGH/ref=sr_1_1?keywords=x&qid=1 oder https://youtu.be/abc123?si=XYZ&t=42 sowie https://shop.example/item?id=7&fbclid=IwAR123");
    const out = await all("[data-clean]");
    const want = ["https://example.com/p?id=5", "https://www.amazon.de/dp/B0ABCDEFGH", "https://youtu.be/abc123?t=42", "https://shop.example/item?id=7"];
    assert(J(out) === J(want), J(out));
  },
  async "unicode-inspector"() {
    await open("unicode-inspector");
    await set("#uni-input", "Pay\u200bPal \ufeffАpple");
    const inv = await text("#uni-invisible"), warn = await ev(`document.querySelector("main").innerText.includes("Mixed scripts")`);
    assert(/2 invisible/.test(inv) && warn, `${inv} mixed=${warn}`);
  },
  async "lorem-ipsum"() {
    await open("lorem-ipsum");
    await clickText("Words"); await set("#lorem-count", "50");
    const st = await text("#lorem-stats"), out = await text("#lorem-out");
    assert(/^50 words/.test(st) && out.startsWith("Lorem ipsum dolor sit amet"), `${st} ${out.slice(0, 40)}`);
  },
  async "password-generator"() {
    await open("password-generator");
    await set("#pw-length", "24");
    const pws = await all("[data-pw]");
    assert(pws.length === 5 && pws.every((p) => p.length === 24 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p)) && new Set(pws).size === 5, J(pws));
    await clickText("Passphrase");
    const ph = await all("[data-pw]"), strength = await text("#pw-strength");
    assert(ph.every((p) => p.split("-").length === 5) && /strong/i.test(strength), `${J(ph)} ${strength}`);
  },
  async "csv-json"() {
    await open("csv-json");
    await set("#csv-input", 'name;age;city\nAnna;31;"Köln, DE"\nBen;27;Berlin');
    const j = JSON.parse(await value("#csv-output"));
    assert(J(j) === J([{ name: "Anna", age: 31, city: "Köln, DE" }, { name: "Ben", age: 27, city: "Berlin" }]), J(j));
    await clickText("JSON → CSV");
    await set("#csv-input", '[{"name":"Anna","address":{"city":"Köln"}},{"name":"Ben","address":{"city":"Berlin"}}]');
    const c = await value("#csv-output");
    assert(c.replace(/\r/g, "") === "name,address.city\nAnna,Köln\nBen,Berlin", J(c)); // textareas normalize CRLF
  },
  async "batch-rename"() {
    const dir = join(WORK, "rename me [test]");
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    for (const n of ["IMG 001.JPG", "IMG 002.JPG", "Notiz & ToDo.txt"]) writeFileSync(join(dir, n), n);
    await open("batch-rename");
    await drop([dir]);
    await waitFor(`document.querySelectorAll("#rn-table tbody tr").length === 3`);
    await set("#rn-find", "IMG ");
    await set("#rn-repl", "Urlaub_");
    await ev(`(() => { const s = [...document.querySelectorAll("main select")].find(s => [...s.options].some(o => o.value === "lower" && o.text === "lowercase")); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "lower"); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await sleep(80);
    await click("#rn-apply");
    await waitFor(`!!document.querySelector("#rn-undo")`);
    const after = readdirSync(dir).sort();
    assert(J(after) === J(["Notiz & ToDo.txt", "Urlaub_001.jpg", "Urlaub_002.jpg"]), J(after));
    await click("#rn-undo");
    await waitFor(`!document.querySelector("#rn-undo")`);
    const back = readdirSync(dir).sort();
    assert(J(back) === J(["IMG 001.JPG", "IMG 002.JPG", "Notiz & ToDo.txt"]), "undo: " + J(back));
    // swap chain: numbering that reuses existing names must not collide
    await set("#rn-find", ""); await set("#rn-repl", "");
    await ev(`(() => { const s = document.querySelector("#rn-num"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "only"); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await sleep(80);
    await click("#rn-apply");
    await waitFor(`!!document.querySelector("#rn-undo")`);
    const num = readdirSync(dir).sort();
    assert(J(num) === J(["01.jpg", "02.jpg", "03.txt"]), "numbering: " + J(num));
  },
  async "find-duplicates"() {
    const dir = join(WORK, "dupes & copies");
    rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, "Unterordner (alt)"), { recursive: true });
    const A = Buffer.alloc(5000, 7), B = Buffer.alloc(5000, 8);
    writeFileSync(join(dir, "Foto.jpg"), A); writeFileSync(join(dir, "Foto - Kopie.jpg"), A); writeFileSync(join(dir, "Unterordner (alt)", "Foto (2).jpg"), A);
    writeFileSync(join(dir, "Anderes.jpg"), B); writeFileSync(join(dir, "klein.txt"), "x");
    await open("find-duplicates");
    await drop([dir]);
    await sleep(200);
    await click("#dup-scan");
    await waitFor(`/sets of duplicates/.test(document.querySelector("#dup-summary")?.textContent ?? "")`);
    const sum = await text("#dup-summary");
    assert(/5 files checked/.test(sum) && /\b1\b sets/.test(sum.replace(/\s+/g, " ")), sum);
    await sleep(300);
    const binOn = await ev(`window.__TAURI_INTERNALS__.invoke("recycle_bin_enabled", { path: ${J(dir)} })`);
    const warned = await ev(`!!document.querySelector("#dup-binoff")`);
    assert(warned === !binOn, `Recycle Bin ${binOn ? "on" : "off"} but warning shown=${warned}`);
    await click("#dup-delete"); await sleep(50); await click("#dup-delete");
    await waitFor(`!document.querySelector("#dup-delete")`);
    const left = [existsSync(join(dir, "Foto.jpg")), existsSync(join(dir, "Foto - Kopie.jpg")), existsSync(join(dir, "Unterordner (alt)", "Foto (2).jpg")), existsSync(join(dir, "Anderes.jpg"))];
    assert(J(left) === J([true, false, false, true]), "kept/removed: " + J(left));
    if (binOn) {
      const bin = execFileSync("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Shell.Application).Namespace(10).Items() | ForEach-Object { $_.Name }"]).toString();
      assert(/Foto - Kopie/.test(bin) && /Foto \(2\)/.test(bin), "not in Recycle Bin");
    } else {
      const review = join(OUT, "Removed duplicates", new Date().toISOString().slice(0, 10), dir.replace(/^([A-Za-z]):/, "$1"));
      assert(existsSync(join(review, "Foto - Kopie.jpg")) && existsSync(join(review, "Unterordner (alt)", "Foto (2).jpg")), "not in review folder " + review);
    }
    console.log(`      (Recycle Bin ${binOn ? "on: files recycled" : "off on this drive: files moved to the review folder"})`);
  },
  async "organize-downloads"() {
    const dir = join(WORK, "Downloads (Test)");
    rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, "Alter Ordner"), { recursive: true });
    for (const n of ["Urlaub.JPG", "Rechnung März.pdf", "Fotos & Docs.zip", "seltsam.xyz", "läuft noch.mp4.crdownload"]) writeFileSync(join(dir, n), n);
    writeFileSync(join(dir, "Rechnung März.pdf:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://www.example.com/rechnungen\r\nHostUrl=https://cdn.example-files.net/r/123.pdf\r\n");
    await open("organize-downloads");
    await drop([dir]);
    await waitFor(`/Organize 4 files/.test(document.querySelector("#org-apply")?.textContent ?? "")`);
    await clickText("By website");
    const site = await text("#org-summary");
    assert(/example\.com 1/.test(site.replace(/\s+/g, " ")) && /Unknown source 3/.test(site.replace(/\s+/g, " ")), "by site: " + site);
    await clickText("By type");
    await click("#org-apply");
    await waitFor(`!!document.querySelector("#org-undo")`);
    const ok = existsSync(join(dir, "Images", "Urlaub.JPG")) && existsSync(join(dir, "Documents", "Rechnung März.pdf")) && existsSync(join(dir, "Archives", "Fotos & Docs.zip")) && existsSync(join(dir, "Other", "seltsam.xyz")) && existsSync(join(dir, "läuft noch.mp4.crdownload"));
    assert(ok, "after organize: " + J(readdirSync(dir)));
    await click("#org-undo");
    await waitFor(`!document.querySelector("#org-undo")`);
    assert(existsSync(join(dir, "Urlaub.JPG")) && existsSync(join(dir, "Rechnung März.pdf")) && existsSync(join(dir, "seltsam.xyz")), "undo: " + J(readdirSync(dir)));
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
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}
await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
await restoreSettings(k, prevRoot);
console.log(`\n${pass} passed, ${fail} failed`);
k.close();
process.exit(fail ? 1 : 0);
