// Small mock of the DeepL API for tests: /v2/translate (tag handling, glossary), /v2/languages, /v2/usage, /v2/glossaries,
// /v2/document (upload, poll, result). "Translation" upper-cases the text outside tags and entities, so tests can see
// exactly what was and was not translated. A POST to /__set changes behaviour: {status403, status456, rate429: n, docPolls, docError}.
import http from "node:http";

export const KEY = "mock-key:fx";

/** Upper-case the text of an XML string, leaving tags and entities alone. */
export const shout = (s) => s.split(/(<[^>]*>|&[#\w]+;)/).map((p, i) => (i % 2 ? p : p.toUpperCase())).join("");

/** @param {{port?: number}} o */
export function startDeepl(o = {}) {
  const S = { status403: false, status456: false, rate429: 0, docPolls: 2, docError: "", used: 1234, limit: 500000 };
  const seen = [];
  const glossaries = new Map();
  const docs = new Map();
  let gid = 1;
  let did = 1;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const buf = Buffer.concat(chunks);
    const url = new URL(req.url, "http://x");
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (url.pathname === "/__set") { Object.assign(S, JSON.parse(buf.toString())); return json(200, S); }
    if (url.pathname === "/__seen") return json(200, seen);
    const ct = req.headers["content-type"] ?? "";
    let body;
    if (ct.includes("application/json") && buf.length) body = JSON.parse(buf.toString());
    seen.push({ method: req.method, path: url.pathname + url.search, auth: req.headers.authorization, ct: ct.split(";")[0], body, bytes: buf.length });
    const auth = req.headers.authorization ?? "";
    if (S.status403 || !auth.startsWith("DeepL-Auth-Key ") || auth.length < 20) return json(403, { message: "Forbidden" });
    const p = url.pathname;
    if (p === "/v2/usage") return json(200, { character_count: S.used, character_limit: S.limit });
    if (p === "/v2/languages") {
      const t = url.searchParams.get("type");
      const base = [["DE", "German"], ["EN", "English"], ["ES", "Spanish"], ["FR", "French"], ["JA", "Japanese"]];
      return json(200, t === "target"
        ? [["DE", "German", true], ["EN-GB", "English (British)", false], ["EN-US", "English (American)", false], ["ES", "Spanish", true], ["FR", "French", true], ["JA", "Japanese", true]].map(([language, name, supports_formality]) => ({ language, name, supports_formality }))
        : base.map(([language, name]) => ({ language, name })));
    }
    if (p === "/v2/translate") {
      if (S.rate429 > 0) { S.rate429--; return json(429, { message: "Too many requests" }); }
      if (S.status456) return json(456, { message: "Quota exceeded" });
      if (!body || !Array.isArray(body.text) || !body.target_lang) return json(400, { message: "Value for 'text' not supported." });
      if (body.text.length > 50) return json(400, { message: "Too many texts" });
      const g = body.glossary_id ? glossaries.get(body.glossary_id) : null;
      const out = body.text.map((t) => {
        let s = shout(t);
        if (g) for (const [a, b] of g.entries) s = s.replace(new RegExp(a.toUpperCase(), "g"), b);
        if (body.formality) s += body.formality === "prefer_more" ? " (SIE)" : " (DU)";
        return { detected_source_language: /\bich\b/i.test(t) ? "DE" : "EN", text: s };
      });
      S.used += body.text.reduce((n, t) => n + t.replace(/<[^>]*>/g, "").length, 0);
      return json(200, { translations: out });
    }
    if (p === "/v2/glossaries" && req.method === "GET") return json(200, { glossaries: [...glossaries.values()].map(({ entries, ...g }) => g) });
    if (p === "/v2/glossaries" && req.method === "POST") {
      const entries = String(body.entries).split("\n").map((l) => l.split("\t"));
      const g = { glossary_id: `g-${gid++}`, name: body.name, ready: true, source_lang: body.source_lang, target_lang: body.target_lang, creation_time: new Date().toISOString(), entry_count: entries.length, entries };
      glossaries.set(g.glossary_id, g);
      const { entries: _e, ...pub } = g;
      return json(201, pub);
    }
    let m = /^\/v2\/glossaries\/([^/]+)(\/entries)?$/.exec(p);
    if (m) {
      const g = glossaries.get(m[1]);
      if (!g) return json(404, { message: "Glossary not found" });
      if (req.method === "DELETE") { glossaries.delete(m[1]); res.writeHead(204); return res.end(); }
      if (m[2]) { res.writeHead(200, { "content-type": "text/tab-separated-values" }); return res.end(g.entries.map((e) => e.join("\t")).join("\n")); }
    }
    if (p === "/v2/document" && req.method === "POST") {
      const raw = buf.toString("latin1");
      const field = (n) => new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)`).exec(raw)?.[1];
      const fm = /name="file"; filename="([^"]+)"\r\nContent-Type: ([^\r]+)\r\n\r\n([\s\S]*)\r\n--/.exec(raw);
      if (!fm) return json(400, { message: "No file" });
      if (!field("target_lang")) return json(400, { message: "Value for 'target_lang' not supported." });
      const id = `doc${did++}`;
      docs.set(id, { key: `key-${id}`, polls: 0, name: fm[1], mime: fm[2], data: Buffer.from(fm[3], "latin1"), target: field("target_lang") });
      return json(200, { document_id: id, document_key: `key-${id}` });
    }
    m = /^\/v2\/document\/([^/]+)(\/result)?$/.exec(p);
    if (m) {
      const d = docs.get(m[1]);
      if (!d || body?.document_key !== d.key) return json(403, { message: "Forbidden" });
      if (!m[2]) {
        d.polls++;
        if (S.docError) return json(200, { document_id: m[1], status: "error", error_message: S.docError });
        if (d.polls <= S.docPolls) return json(200, { document_id: m[1], status: d.polls === 1 ? "queued" : "translating", seconds_remaining: 1 });
        return json(200, { document_id: m[1], status: "done", billed_characters: 50000 });
      }
      res.writeHead(200, { "content-type": d.mime });
      return res.end(Buffer.concat([Buffer.from(`[${d.target}] `), d.data]));
    }
    json(404, { message: "not found" });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ url: `http://127.0.0.1:${port}`, port, state: S, seen, glossaries, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) });
    });
  });
}

if (import.meta.main) {
  const m = await startDeepl({ port: Number(process.argv[2] ?? 8787) });
  console.log(`mock DeepL on ${m.url}`);
}
