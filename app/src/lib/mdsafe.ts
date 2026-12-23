// Markdown → standalone, printable HTML page for the Markdown to PDF tool.
//
// The page is rendered by WebView2 with JavaScript, so untrusted .md files must not be able to inject
// active or remote content. Two independent layers:
//  1. an allow-list: marked's link/image/html renderers only emit known tags and attributes, and URLs
//     only with allowed schemes (no remote images, no absolute local paths);
//  2. a Content-Security-Policy in the template that blocks scripts and every network request even if
//     layer 1 were bypassed.
import { Marked } from "marked";

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Policy of the generated page: no scripts, no network; images only inline or from local files. */
export const MD_PAGE_CSP = "default-src 'none'; img-src data: file:; style-src 'unsafe-inline'";

/** Characters a browser ignores inside a URL scheme (controls, whitespace, zero-width, BOM). */
// eslint-disable-next-line no-control-regex
const URL_NOISE = /[\u0000-\u0020\u007f-\u00a0\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f\u2060\u3000\ufeff]/g;

/** Decode the entities a browser would decode in an attribute value before it parses the URL. */
function decodeEntities(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&(Tab|NewLine|colon);?/gi, (_, n) => ({ tab: "\t", newline: "\n", colon: ":" })[n.toLowerCase() as "tab"]);
}

function urlScheme(href: string): string | null {
  const clean = decodeEntities(href).replace(URL_NOISE, "");
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(clean);
  return m ? m[1].toLowerCase() : null;
}

const isRelative = (href: string) => {
  const clean = decodeEntities(href).replace(URL_NOISE, "");
  return clean !== "" && urlScheme(href) === null && !/^[\\/]/.test(clean);
};

/** URL for an `<a href>`: http(s), mailto, same-page anchors and relative paths. Null = drop the link. */
export function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const clean = decodeEntities(href).replace(URL_NOISE, "");
  if (clean.startsWith("#")) return href;
  const s = urlScheme(href);
  if (s === "http" || s === "https" || s === "mailto") return href;
  return s === null && isRelative(href) ? href : null;
}

/** URL for an `<img src>`: inline raster data or a path relative to the .md file. Never remote. */
export function safeImgSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  const clean = decodeEntities(src).replace(URL_NOISE, "");
  if (/^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=]*$/i.test(clean)) return clean;
  return isRelative(src) ? src : null;
}

const TAG_ALLOW = new Set([
  "a", "b", "blockquote", "br", "code", "del", "details", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd",
  "li", "mark", "ol", "p", "pre", "s", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
  "tr", "u", "ul",
]);
const VOID = new Set(["br", "hr", "img"]);

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/g;

/** Keep one attribute only if it is on the per-tag allow-list and its value is safe. */
function keepAttr(tag: string, name: string, raw: string): string | null {
  const v = raw.replace(/&amp;/gi, "&");
  const n = name.toLowerCase();
  if (n === "title" || n === "alt") return `${n}="${esc(v)}"`;
  if (tag === "a" && n === "href") {
    const u = safeHref(v);
    return u === null ? null : `href="${esc(u)}"`;
  }
  if (tag === "img" && n === "src") {
    const u = safeImgSrc(v);
    return u === null ? null : `src="${esc(u)}"`;
  }
  if (tag === "img" && (n === "width" || n === "height") && /^\d{1,4}%?$/.test(v)) return `${n}="${v}"`;
  if ((tag === "td" || tag === "th") && (n === "colspan" || n === "rowspan") && /^\d{1,3}$/.test(v)) return `${n}="${v}"`;
  if (n === "align" && /^(left|right|center|justify)$/i.test(v)) return `align="${v.toLowerCase()}"`;
  if (tag === "details" && n === "open") return "open";
  return null;
}

/**
 * Allow-list filter for raw HTML found in Markdown. Only the tags in TAG_ALLOW survive, rebuilt from
 * scratch with whitelisted attributes; everything else (script, style, iframe, svg, form, link, meta,
 * event handlers, inline styles, comments, unterminated tags) is shown as plain text or dropped.
 */
export function sanitizeHtmlFragment(html: string): string {
  const noComments = html.replace(COMMENT_RE, "");
  let out = "";
  let last = 0;
  const plain = (t: string) => t.replace(/</g, "&lt;");
  for (const m of noComments.matchAll(TAG_RE)) {
    out += plain(noComments.slice(last, m.index));
    last = m.index + m[0].length;
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (!TAG_ALLOW.has(tag)) {
      out += esc(m[0]);
      continue;
    }
    if (closing) {
      if (!VOID.has(tag)) out += `</${tag}>`;
      continue;
    }
    const attrs: string[] = [];
    for (const a of m[3].matchAll(ATTR_RE)) {
      const kept = keepAttr(tag, a[1], a[2] ?? a[3] ?? a[4] ?? "");
      if (kept) attrs.push(kept);
    }
    if (tag === "img" && !attrs.some((a) => a.startsWith("src="))) {
      out += esc(m[0]);
      continue;
    }
    out += `<${tag}${attrs.length ? " " + attrs.join(" ") : ""}>`;
  }
  return out + plain(noComments.slice(last));
}

const md = new Marked({ async: false, gfm: true });
md.use({
  renderer: {
    html({ text }) {
      return sanitizeHtmlFragment(text);
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const u = safeHref(href);
      if (u === null) return text;
      return `<a href="${esc(u)}"${title ? ` title="${esc(title)}"` : ""}>${text}</a>`;
    },
    image({ href, title, text }) {
      const u = safeImgSrc(href);
      if (u === null) return esc(text || "");
      return `<img src="${esc(u)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ""}>`;
    },
  },
});

/** Markdown → sanitized HTML fragment (see the header comment for the guarantees). */
export function renderMarkdown(src: string): string {
  return md.parse(src.replace(/^\uFEFF/, "")) as string;
}

/** Markdown → standalone HTML page, with a CSP that forbids scripts and network access. */
export function markdownToHtml(src: string, title: string, baseDir: string, paper: string) {
  const body = renderMarkdown(src);
  const base = "file:///" + encodeURI(baseDir.replace(/\\/g, "/")).replace(/#/g, "%23") + "/";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${MD_PAGE_CSP}"><base href="${esc(base)}"><title>${esc(title)}</title><style>
@page { size: ${paper === "letter" ? "letter" : "A4"}; }
body { font: 11pt/1.6 "Segoe UI", system-ui, sans-serif; color: #1f2328; margin: 0; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.4em 0 .5em; page-break-after: avoid; }
h1 { font-size: 22pt; border-bottom: 1px solid #d0d7de; padding-bottom: .25em; } h2 { font-size: 16pt; border-bottom: 1px solid #d0d7de; padding-bottom: .2em; } h3 { font-size: 13pt; }
p, ul, ol, blockquote, table, pre { margin: 0 0 .9em; }
a { color: #0969da; text-decoration: none; }
code { font: 9.5pt Consolas, "Cascadia Mono", monospace; background: #f3f4f6; padding: .1em .35em; border-radius: 4px; }
pre { background: #f6f8fa; padding: 10px 12px; border-radius: 6px; overflow-wrap: anywhere; white-space: pre-wrap; page-break-inside: avoid; }
pre code { background: none; padding: 0; }
blockquote { border-left: 4px solid #d0d7de; color: #57606a; padding: 0 1em; margin-left: 0; }
table { border-collapse: collapse; } th, td { border: 1px solid #d0d7de; padding: 5px 10px; } th { background: #f6f8fa; } tr { page-break-inside: avoid; }
img { max-width: 100%; } hr { border: 0; border-top: 1px solid #d0d7de; margin: 1.5em 0; }
li input[type=checkbox] { margin-right: .4em; }
</style></head><body>${body}</body></html>`;
}
