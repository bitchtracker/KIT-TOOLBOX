// Built-in keyword search (Okapi BM25) for Ask a Document when the server has no embeddings. No model, no network.

const STOP = new Set(
  ("the a an and or of to in is it that for on with as was at by be this are from but not have has had you he she they we his her its their our your what which who when where why how " +
    "do does did so if then than there here can will would should could into about over more most no yes also i me my them up out all any " +
    "der die das und ist ein eine zu den von mit sich des auf für im dem nicht es als auch an er sie wir ich le la les un une des du de et est en que qui pour dans el los las y es por con una").split(" "),
);

/** Lower-case word tokens with a light suffix stemmer, stop words removed. */
export function tokenize(text: string, keepStop = false): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().normalize("NFKC").matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (!keepStop && (STOP.has(w) || w.length < 2) && !/^\d+$/.test(w)) continue;
    out.push(stem(w));
  }
  return out;
}

function stem(w: string): string {
  if (w.length < 4 || !/^[a-z]+$/.test(w)) return w;
  let r = w;
  if (r.endsWith("ies")) r = r.slice(0, -3) + "y";
  else if (r.endsWith("sses")) r = r.slice(0, -2);
  else
    for (const suf of ["ing", "ed", "s"]) {
      if (r.endsWith(suf) && r.length - suf.length >= 3 && !(suf === "s" && r.endsWith("ss"))) {
        r = r.slice(0, -suf.length);
        break;
      }
    }
  return r.length > 3 && r.endsWith("e") ? r.slice(0, -1) : r;
}

export interface Bm25Hit {
  index: number;
  score: number;
}

export class Bm25 {
  private tf: Map<string, number>[] = [];
  private len: number[] = [];
  private df = new Map<string, number>();
  private avg = 0;
  private k1 = 1.5;
  private b = 0.75;

  constructor(docs: string[]) {
    let total = 0;
    for (const d of docs) {
      const m = new Map<string, number>();
      const toks = tokenize(d);
      for (const t of toks) m.set(t, (m.get(t) ?? 0) + 1);
      for (const t of m.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.tf.push(m);
      this.len.push(toks.length);
      total += toks.length;
    }
    this.avg = docs.length ? total / docs.length : 0;
  }

  get size() {
    return this.tf.length;
  }

  /** Best matches first; passages sharing no word with the query are not returned. */
  search(query: string, k: number): Bm25Hit[] {
    const q = [...new Set(tokenize(query))];
    const n = this.tf.length;
    const hits: Bm25Hit[] = [];
    for (let i = 0; i < n; i++) {
      let score = 0;
      for (const t of q) {
        const f = this.tf[i].get(t);
        if (!f) continue;
        const df = this.df.get(t) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        score += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * this.len[i]) / (this.avg || 1)));
      }
      if (score > 0) hits.push({ index: i, score });
    }
    return hits.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, k);
  }
}
