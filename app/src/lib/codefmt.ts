// Code Formatter / Minifier (pure logic; heavy engines are loaded on demand with dynamic import).

export type CodeLang = "javascript" | "typescript" | "json" | "html" | "css" | "scss" | "less" | "xml" | "yaml" | "markdown" | "sql";
export type SqlDialect = "sql" | "postgresql" | "mysql" | "sqlite" | "transactsql";

export const LANGS: { id: CodeLang; label: string; ext: string }[] = [
  { id: "javascript", label: "JavaScript", ext: "js" },
  { id: "typescript", label: "TypeScript", ext: "ts" },
  { id: "json", label: "JSON", ext: "json" },
  { id: "html", label: "HTML", ext: "html" },
  { id: "css", label: "CSS", ext: "css" },
  { id: "scss", label: "SCSS", ext: "scss" },
  { id: "less", label: "LESS", ext: "less" },
  { id: "xml", label: "XML", ext: "xml" },
  { id: "yaml", label: "YAML", ext: "yaml" },
  { id: "markdown", label: "Markdown", ext: "md" },
  { id: "sql", label: "SQL", ext: "sql" },
];

export const SQL_DIALECTS: { id: SqlDialect; label: string }[] = [
  { id: "sql", label: "Standard SQL" },
  { id: "postgresql", label: "PostgreSQL" },
  { id: "mysql", label: "MySQL" },
  { id: "sqlite", label: "SQLite" },
  { id: "transactsql", label: "T-SQL (SQL Server)" },
];

export const MINIFIABLE: CodeLang[] = ["javascript", "json", "html", "css", "xml", "sql"];

export interface FormatOptions {
  indent: 2 | 4 | "tab";
  width: 80 | 100 | 120;
  singleQuote: boolean;
  dialect: SqlDialect;
}
export const DEFAULT_FORMAT: FormatOptions = { indent: 2, width: 80, singleQuote: false, dialect: "sql" };

export function langFromPath(path: string): CodeLang | null {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "";
  const map: Record<string, CodeLang> = {
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
    json: "json", html: "html", htm: "html", css: "css", scss: "scss", less: "less",
    xml: "xml", svg: "xml", xsl: "xml", csproj: "xml", plist: "xml",
    yaml: "yaml", yml: "yaml", md: "markdown", markdown: "markdown", sql: "sql",
  };
  return map[ext] ?? null;
}

const HTML_TAGS = /<(html|head|body|div|span|p|a|ul|ol|li|table|tr|td|script|style|link|meta|img|br|h[1-6]|section|article|header|footer|nav|main|form|input|button)\b/i;

/** Heuristic language detection. Returns null if unsure. */
export function detectLang(code: string): CodeLang | null {
  const full = code.replace(/^\uFEFF/, "").trim();
  if (!full) return null;
  // The heuristics below are regexes that rescan on unclosed brackets: look at the head and the tail only.
  const t = full.length > 5000 ? `${full.slice(0, 4000)}\n${full.slice(-1000)}` : full;
  if (/^<\?xml/i.test(t)) return "xml";
  if (/^<!doctype html/i.test(t) || /^<html/i.test(t)) return "html";
  if (t[0] === "<") return HTML_TAGS.test(t) ? "html" : "xml";
  if (t[0] === "{" || t[0] === "[") {
    try {
      JSON.parse(full);
      return "json";
    } catch {
      /* not JSON */
    }
  }
  if (/^\s*(select|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+(table|view|index|unique|or\s+replace|procedure|function|database)|alter\s+table|drop\s+(table|view|index)|with\s+\w+\s+as\s*\()\b/i.test(t)) return "sql";
  const jsKw = /\b(function|const|let|var|return|import|export|class|=>|console\.|require\()/.test(t);
  const tsHint = /\binterface\s+\w+\s*\{|\btype\s+\w+\s*=|:\s*(string|number|boolean|any|void|unknown)\b|\bas\s+const\b|\benum\s+\w+|\bprivate\s+\w+|\breadonly\s+\w+|<\w+(\[\])?>\s*\(/.test(t);
  if (jsKw || tsHint) return tsHint ? "typescript" : "javascript";
  if (/\{[^{}]*?[\w-]+\s*:\s*[^;{}]+/.test(t) && /\}\s*$/.test(t) && !/:\s*$/.test(t.split("{")[0])) {
    if (/(^|\n)\s*\$[\w-]+\s*:|@mixin|@include|@extend|#\{/.test(t)) return "scss";
    if (/(^|\n)\s*@[\w-]+\s*:|\.[\w-]+\(\);|when\s*\(/.test(t)) return "less";
    if (/&[:.\-\s{]/.test(t)) return "scss";
    return "css";
  }
  if (/^#{1,6}\s+\S/m.test(t) || /\[[^\]]+\]\([^)]+\)/.test(t) || /^```/m.test(t) || /^\s*[-*+]\s+\S/m.test(t) && !/^\s*[\w"-]+:\s/m.test(t)) return "markdown";
  if (/^(---\s*\n)?\s*[\w"'-]+\s*:(\s|$)/m.test(t) && !/[;{}]\s*$/m.test(t)) return "yaml";
  return null;
}

function bytes(s: string) {
  return new TextEncoder().encode(s).length;
}
export function sizeStats(before: string, after: string) {
  const b = bytes(before), a = bytes(after);
  return { before: b, after: a, saved: b ? Math.round(((b - a) / b) * 1000) / 10 : 0 };
}
export function humanBytes(n: number) {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
}

/** Turn engine errors into one friendly line, with position when known. */
export function friendlyError(e: unknown): string {
  const err = e as { message?: string; loc?: { start?: { line: number; column: number } }; line?: number; col?: number; column?: number };
  let msg = String(err?.message ?? e).split("\n")[0].replace(/\s*\(\d+:\d+\)\s*$/, "");
  const loc = err?.loc?.start;
  if (loc && !/^Line \d+/.test(msg)) msg = `Line ${loc.line}, column ${loc.column}: ${msg}`;
  else if (err?.line && !/^Line \d+/.test(msg)) msg = `Line ${err.line}${err.col ?? err.column ? `, column ${err.col ?? err.column}` : ""}: ${msg}`;
  return msg;
}

// ---------------------------------------------------------------- markup tokenizer

interface Tok {
  t: "open" | "close" | "text" | "comment" | "cdata" | "decl" | "raw";
  s: string;
  name?: string;
  self?: boolean;
  line: number;
}

const RAW_HTML = new Set(["pre", "textarea", "script", "style"]);
const VOID_HTML = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

/** Returns a fast offset → 1-based line lookup for s. */
function lineIndex(s: string) {
  const nl: number[] = [];
  for (let k = s.indexOf("\n"); k >= 0; k = s.indexOf("\n", k + 1)) nl.push(k);
  return (_s: string, i: number) => {
    let lo = 0, hi = nl.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nl[mid] < i) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

/** Find the end of a tag starting at i ("<"), respecting quoted attribute values. Returns index after ">". */
function tagEnd(s: string, i: number): number {
  let q = "";
  for (let k = i + 1; k < s.length; k++) {
    const c = s[k];
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === ">") return k + 1;
  }
  return -1;
}

function tokenize(s: string, html: boolean): Tok[] {
  const out: Tok[] = [];
  const lineAt = lineIndex(s);
  let i = 0;
  const err = (m: string, at: number): never => {
    throw Object.assign(new Error(m), { line: lineAt(s, at) });
  };
  while (i < s.length) {
    if (s[i] === "<") {
      if (s.startsWith("<!--", i)) {
        const e = s.indexOf("-->", i + 4);
        if (e < 0) err("Unclosed comment", i);
        out.push({ t: "comment", s: s.slice(i, e + 3), line: lineAt(s, i) });
        i = e + 3;
        continue;
      }
      if (s.startsWith("<![CDATA[", i)) {
        const e = s.indexOf("]]>", i);
        if (e < 0) err("Unclosed CDATA section", i);
        out.push({ t: "cdata", s: s.slice(i, e + 3), line: lineAt(s, i) });
        i = e + 3;
        continue;
      }
      if (s.startsWith("<?", i)) {
        const e = s.indexOf("?>", i);
        if (e < 0) err("Unclosed processing instruction", i);
        out.push({ t: "decl", s: s.slice(i, e + 2), line: lineAt(s, i) });
        i = e + 2;
        continue;
      }
      if (s.startsWith("<!", i)) {
        // DOCTYPE (may contain an internal subset in [...]) or <![endif]>
        let depth = 0, k = i + 2;
        for (; k < s.length; k++) {
          if (s[k] === "[") depth++;
          else if (s[k] === "]") depth--;
          else if (s[k] === ">" && depth <= 0) break;
        }
        out.push({ t: "decl", s: s.slice(i, k + 1), line: lineAt(s, i) });
        i = k + 1;
        continue;
      }
      const m = /^<(\/?)([A-Za-z_][\w:.\-]*)/.exec(s.slice(i, i + 200));
      if (m) {
        const e = tagEnd(s, i);
        if (e < 0) err(`Unclosed tag <${m[2]}`, i);
        const raw = s.slice(i, e);
        const name = m[2];
        const line = lineAt(s, i);
        if (m[1]) {
          out.push({ t: "close", s: raw, name, line });
          i = e;
          continue;
        }
        const self = /\/\s*>$/.test(raw) || (html && VOID_HTML.has(name.toLowerCase()));
        out.push({ t: "open", s: raw, name, self, line });
        i = e;
        if (html && !self && RAW_HTML.has(name.toLowerCase())) {
          const re = new RegExp(`</${name}\\s*>`, "i");
          const rest = s.slice(i);
          const cm = re.exec(rest);
          const end = cm ? i + cm.index : s.length;
          if (end > i) out.push({ t: "raw", s: s.slice(i, end), line: lineAt(s, i) });
          if (cm) out.push({ t: "close", s: cm[0], name, line: lineAt(s, end) });
          i = cm ? end + cm[0].length : s.length;
        }
        continue;
      }
    }
    // text up to next "<" that starts markup
    let k = s.indexOf("<", i + 1);
    while (k >= 0 && !/^<([A-Za-z_/!?])/.test(s.slice(k, k + 2))) k = s.indexOf("<", k + 1);
    if (k < 0) k = s.length;
    out.push({ t: "text", s: s.slice(i, k), line: lineAt(s, i) });
    i = k;
  }
  return out;
}

/** Collapse whitespace between attributes (outside quotes) in a start/end tag. */
function tidyTag(tag: string): string {
  let out = "", q = "";
  for (let k = 0; k < tag.length; k++) {
    const c = tag[k];
    if (q) {
      out += c;
      if (c === q) q = "";
    } else if (c === '"' || c === "'") {
      q = c;
      out += c;
    } else if (/\s/.test(c)) {
      if (!out.endsWith(" ")) out += " ";
    } else out += c;
  }
  return tidyEquals(out).replace(/\s+(\/?>)$/, "$1");
}

/** Remove whitespace around "=" in a tag, but never inside quoted attribute values. */
function tidyEquals(tag: string): string {
  let out = "", q = "";
  for (let k = 0; k < tag.length; k++) {
    const c = tag[k];
    if (q) {
      out += c;
      if (c === q) q = "";
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      out += c;
      continue;
    }
    if (c === " ") {
      if (out.endsWith("=") || tag[k + 1] === "=") continue;
      out += c;
      continue;
    }
    if (c === "=") {
      if (out.endsWith(" ")) out = out.slice(0, -1);
      out += c;
      continue;
    }
    out += c;
  }
  return out;
}

const isConditional = (c: string) => /^<!--\s*\[if\b|^<!--\s*<!\[endif\]|\[endif\]\s*-->$|^<!--\s*<!-->/i.test(c);

const BLOCK = new Set(
  ("html head body title meta link base script style noscript div p ul ol li dl dt dd table thead tbody tfoot tr td th caption colgroup col section article " +
    "header footer nav main aside h1 h2 h3 h4 h5 h6 form fieldset legend figure figcaption blockquote hr br pre textarea select option optgroup iframe " +
    "address details summary dialog menu template video audio source canvas svg").split(" "),
);

/**
 * Whitespace-collapsing minifier for HTML / XML.
 * Never touches the contents of <pre>, <textarea>, <script>, <style> (HTML) or CDATA; keeps
 * conditional comments, strips normal comments.
 */
export function minifyMarkup(src: string, xml = false): string {
  const toks = tokenize(src, !xml).filter((t) => t.t !== "comment" || isConditional(t.s));
  // merge adjacent text tokens (after comment removal)
  const m: Tok[] = [];
  for (const t of toks) {
    const last = m[m.length - 1];
    if (t.t === "text" && last?.t === "text") last.s += t.s;
    else m.push({ ...t });
  }
  const isBlockTok = (t: Tok | undefined) =>
    !t || t.t === "decl" || t.t === "comment" || ((t.t === "open" || t.t === "close") && BLOCK.has((t.name ?? "").toLowerCase()));
  let out = "";
  for (let i = 0; i < m.length; i++) {
    const t = m[i];
    if (t.t === "text") {
      if (xml) {
        if (!/[^ \t\r\n\f]/.test(t.s)) continue;
        out += t.s;
        continue;
      }
      let s = t.s.replace(/[ \t\r\n\f]+/g, " "); // HTML whitespace only: U+00A0 and the wide spaces are content
      if (isBlockTok(m[i - 1])) s = s.replace(/^ /, "");
      if (isBlockTok(m[i + 1])) s = s.replace(/ $/, "");
      out += s;
    } else if (t.t === "open" || t.t === "close") out += tidyTag(t.s);
    else out += t.s;
  }
  return out.replace(/^[ \t\r\n\f]+/, "").replace(/[ \t\r\n\f]+$/, "");
}

interface XNode {
  kind: "el" | "text" | "cdata" | "comment" | "decl";
  s: string;
  name?: string;
  self?: boolean;
  close?: string;
  children?: XNode[];
}

/** Small XML pretty-printer: keeps text, CDATA, comments and attributes intact. */
export function formatXml(src: string, indent = "  "): string {
  const toks = tokenize(src.replace(/^\uFEFF/, ""), false);
  const root: XNode = { kind: "el", s: "", children: [] };
  const stack: XNode[] = [root];
  for (const t of toks) {
    const top = stack[stack.length - 1];
    if (t.t === "open") {
      const n: XNode = { kind: "el", s: t.s.trim(), name: t.name, self: t.self, children: [] };
      top.children!.push(n);
      if (!t.self) stack.push(n);
    } else if (t.t === "close") {
      if (stack.length < 2 || top.name !== t.name) {
        throw Object.assign(new Error(stack.length < 2 ? `Unexpected closing tag </${t.name}>` : `Expected </${top.name}> but found </${t.name}>`), { line: t.line });
      }
      top.close = t.s.trim();
      stack.pop();
    } else if (t.t === "text") {
      if (t.s.trim()) top.children!.push({ kind: "text", s: t.s });
    } else top.children!.push({ kind: t.t === "raw" ? "text" : (t.t as XNode["kind"]), s: t.s });
  }
  if (stack.length > 1) throw new Error(`Unclosed element <${stack[stack.length - 1].name}>`);
  const lines: string[] = [];
  const render = (n: XNode, d: number) => {
    const pad = indent.repeat(d);
    if (n.kind !== "el") {
      lines.push(pad + (n.kind === "text" ? n.s.trim() : n.s));
      return;
    }
    if (n.self) return void lines.push(pad + n.s);
    const kids = n.children!;
    const close = n.close ?? `</${n.name}>`;
    if (!kids.length) return void lines.push(pad + n.s + close);
    if (kids.length === 1 && (kids[0].kind === "text" || kids[0].kind === "cdata")) return void lines.push(pad + n.s + kids[0].s + close);
    lines.push(pad + n.s);
    for (const k of kids) render(k, d + 1);
    lines.push(pad + close);
  };
  for (const k of root.children!) render(k, 0);
  return lines.join("\n") + "\n";
}

const SQL_WS = /[ \t\r\n\f]/;

/**
 * Remove SQL comments and collapse whitespace outside string literals / quoted identifiers.
 * A backslash escapes the next character only in MySQL strings and PostgreSQL E'...' strings; in every other
 * dialect (and by default) it is an ordinary character. `/*! ... *\/` and `/*+ ... *\/` comments are code
 * (MySQL conditional comments, optimizer hints) and are kept as written.
 */
export function minifySql(src: string, dialect: SqlDialect = "sql"): string {
  let out = "";
  let i = 0;
  const push = (s: string) => (out += s);
  const space = () => {
    if (out && !/[ \t\r\n\f(,;=]$/.test(out)) out += " ";
  };
  while (i < src.length) {
    const c = src[i];
    const two = src.slice(i, i + 2);
    if (two === "--") {
      const e = src.indexOf("\n", i);
      i = e < 0 ? src.length : e + 1;
      space();
      continue;
    }
    if (two === "/*") {
      const e = src.indexOf("*/", i + 2);
      const end = e < 0 ? src.length : e + 2;
      if (src[i + 2] === "!" || src[i + 2] === "+") {
        space();
        push(src.slice(i, end));
      } else space();
      i = end;
      continue;
    }
    if (c === "#") {
      // MySQL-style line comment, only at the start of a line (# is also a PostgreSQL operator)
      let lineStart = true;
      for (let j = i - 1; j >= 0; j--) {
        if (src[j] === "\n" || src[j] === "\r") break;
        if (!SQL_WS.test(src[j])) {
          lineStart = false;
          break;
        }
      }
      if (lineStart) {
        const e = src.indexOf("\n", i);
        i = e < 0 ? src.length : e + 1;
        space();
        continue;
      }
    }
    if (c === "'" || c === '"' || c === "`") {
      let k = i + 1;
      const backslash = dialect === "mysql" || (c === "'" && dialect === "postgresql" && /(?:^|[^\w$])[eE]$/.test(src.slice(Math.max(0, i - 2), i)));
      for (; k < src.length; k++) {
        if (backslash && src[k] === "\\") {
          // backslash escapes (MySQL strings, PostgreSQL E'...' strings): skip the escaped character
          k++;
          continue;
        }
        if (src[k] === c) {
          if (src[k + 1] === c) k++;
          else break;
        }
      }
      push(src.slice(i, k + 1));
      i = k + 1;
      continue;
    }
    if (c === "$") {
      const m = /^\$([A-Za-z_]\w*)?\$/.exec(src.slice(i));
      if (m) {
        const e = src.indexOf(m[0], i + m[0].length);
        const end = e < 0 ? src.length : e + m[0].length;
        push(src.slice(i, end));
        i = end;
        continue;
      }
    }
    if (SQL_WS.test(c)) {
      while (i < src.length && SQL_WS.test(src[i])) i++;
      space();
      continue;
    }
    if (c === "," || c === ")" || c === ";" || c === "(" || c === "=") out = out.replace(/ $/, "");
    push(c);
    i++;
  }
  return out.trim();
}

// ---------------------------------------------------------------- prettier / engines

async function prettierFormat(code: string, parser: string, opts: FormatOptions): Promise<string> {
  const prettier = await import("prettier/standalone");
  let plugins: unknown[];
  switch (parser) {
    case "babel":
    case "json":
      plugins = await Promise.all([import("prettier/plugins/babel"), import("prettier/plugins/estree")]);
      break;
    case "typescript":
      plugins = await Promise.all([import("prettier/plugins/typescript"), import("prettier/plugins/estree")]);
      break;
    case "html":
      plugins = await Promise.all([import("prettier/plugins/html"), import("prettier/plugins/postcss"), import("prettier/plugins/babel"), import("prettier/plugins/estree")]);
      break;
    case "css":
    case "scss":
    case "less":
      plugins = [await import("prettier/plugins/postcss")];
      break;
    case "yaml":
      plugins = [await import("prettier/plugins/yaml")];
      break;
    default:
      plugins = [await import("prettier/plugins/markdown")];
  }
  return prettier.format(code, {
    parser,
    plugins: plugins as never,
    tabWidth: opts.indent === "tab" ? 2 : opts.indent,
    useTabs: opts.indent === "tab",
    printWidth: opts.width,
    singleQuote: opts.singleQuote,
  });
}

const PARSER: Partial<Record<CodeLang, string>> = {
  javascript: "babel", typescript: "typescript", json: "json", html: "html", css: "css", scss: "scss", less: "less", yaml: "yaml", markdown: "markdown",
};

/** Pretty-print code. Throws on syntax errors (use friendlyError for display). */
export async function formatCode(code: string, lang: CodeLang, opts: FormatOptions = DEFAULT_FORMAT): Promise<string> {
  const ind = opts.indent === "tab" ? "\t" : " ".repeat(opts.indent);
  if (lang === "xml") return formatXml(code, ind);
  if (lang === "sql") {
    const { format } = await import("sql-formatter");
    return format(code, { language: opts.dialect, tabWidth: opts.indent === "tab" ? 2 : opts.indent, useTabs: opts.indent === "tab", expressionWidth: Math.round(opts.width / 2), keywordCase: "upper" }) + "\n";
  }
  if (lang === "json") {
    // JSON.parse first for a precise error, then prettier for wrapping-aware output
    JSON.parse(code);
  }
  return prettierFormat(code, PARSER[lang]!, opts);
}

/** Strip insignificant whitespace from JSON text without re-serialising values
 *  (JSON.parse/stringify would round big integers and drop duplicate keys). */
function compactJson(src: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      out += c;
      if (c === "\\") {
        if (i + 1 < src.length) out += src[++i];
      } else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (!/\s/.test(c)) out += c;
  }
  return out;
}

/** Minify code. Throws on syntax errors or unsupported languages. */
export async function minifyCode(code: string, lang: CodeLang, dialect: SqlDialect = "sql"): Promise<string> {
  switch (lang) {
    case "javascript": {
      const { minify } = await import("terser");
      const r = await minify(code, { compress: true, mangle: true, format: { comments: /^!|@license|@preserve/ } });
      return r.code ?? "";
    }
    case "css": {
      const csso = await import("csso");
      return csso.minify(code, { restructure: true }).css;
    }
    case "json":
      JSON.parse(code); // validates and gives a precise syntax error
      return compactJson(code);
    case "html":
      return minifyMarkup(code, false);
    case "xml":
      return minifyMarkup(code, true);
    case "sql":
      return minifySql(code, dialect);
    case "typescript":
      throw new Error("TypeScript can't be minified directly. Compile it to JavaScript first, or switch the language to JavaScript if it has no type annotations.");
    default:
      throw new Error(`Minify isn't available for ${LANGS.find((l) => l.id === lang)?.label ?? lang}. Supported: JavaScript, JSON, HTML, CSS, XML and SQL.`);
  }
}
