// Tool search / command-palette matching: exact and prefix matches rank above substring and fuzzy
// matches; typos and transpositions still find the tool. Pure logic (unit-tested in scripts/unit/search.test.ts).

export interface Searchable {
  name: string;
  desc: string;
  cat: string;
  keywords?: string;
  aliases?: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Optimal string alignment (Damerau-Levenshtein with adjacent transpositions), cut off past `max`. */
export function editDistance(a: string, b: string, max = 99): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = 99;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
      d[i][j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9\u00c0-\u024f]+/).filter(Boolean);

function typoLimit(token: string) {
  return token.length >= 7 ? 2 : token.length >= 3 ? 1 : 0;
}

/** Best match score of one query token inside one field (higher is better, -1 = no match). */
function tokenInField(token: string, field: string, weight: number): number {
  if (!field) return -1;
  if (field === token) return 100 * weight;
  if (field.startsWith(token)) return 92 * weight;
  if (field.includes(token)) return 75 * weight;
  let best = -1;
  const list = words(field);
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const atStart = i === 0 ? 8 : 0;
    if (w === token) best = Math.max(best, (98 + atStart) * weight);
    else if (w.startsWith(token)) best = Math.max(best, (88 + atStart) * weight);
    else if (token.length >= 3 && w.includes(token)) best = Math.max(best, (68 + atStart) * weight);
    else {
      const lim = typoLimit(token);
      if (lim > 0) {
        const dist = editDistance(token, w, lim);
        if (dist <= lim) best = Math.max(best, (60 - dist * 12 + atStart) * weight);
      }
    }
  }
  return best;
}

function tokenScore(token: string, t: Searchable): number {
  const name = norm(t.name);
  const aliases = (t.aliases ?? []).map(norm);
  let best = tokenInField(token, name, 1.2);
  for (const a of aliases) best = Math.max(best, tokenInField(token, a, 1.1));
  best = Math.max(best, tokenInField(token, norm(t.desc), 0.75));
  best = Math.max(best, tokenInField(token, norm(t.keywords ?? ""), 0.7));
  best = Math.max(best, tokenInField(token, norm(t.cat), 0.55));
  if (best < 0) {
    // compact subsequence of the name ("jsn" → JSON Formatter)
    let i = 0, first = -1, last = -1;
    for (let k = 0; k < name.length && i < token.length; k++) {
      if (name[k] === token[i]) {
        if (first < 0) first = k;
        last = k;
        i++;
      }
    }
    if (i === token.length) {
      const span = last - first + 1 - token.length;
      best = 30 + (first === 0 ? 5 : 0) + Math.max(0, 5 - span) * 0.5;
    }
  }
  return best;
}

/** Search score for a tool (higher is better), or -1 when the query does not match. */
export function fuzzy(query: string, t: Searchable): number {
  const q = norm(query);
  if (!q) return 0;
  const name = norm(t.name);
  const aliases = (t.aliases ?? []).map(norm);
  if (name === q) return 1200;
  if (aliases.includes(q)) return 1150;
  if (name.startsWith(q)) return 1000;
  if (aliases.some((a) => a.startsWith(q))) return 960;
  if (name.includes(q)) return 880;
  if (aliases.some((a) => a.includes(q))) return 840;

  const tokens = q.split(" ").filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    const s = tokenScore(token, t);
    if (s < 0) return -1;
    total += s;
  }
  return 400 + total / tokens.length;
}
