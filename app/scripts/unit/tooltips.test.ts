// fitMiddle: file names are shortened in the middle, the extension stays, the result always fits.
import { fitMiddle } from "../../src/lib/tooltips.ts";

let fails = 0;
const check = (name: string, ok: boolean, info = "") => { if (!ok) { fails++; console.log("FAIL", name, info); } };
const m = (s: string) => s.length * 7; // monospace stand-in for canvas measureText

check("fits: unchanged", fitMiddle("clip.mp4", 200, m) === "clip.mp4");
const a = fitMiddle("very-long-name-of-a-holiday-video.mp4", 12 * 7, m);
check("keeps extension", a.endsWith("p4") && a.endsWith(".mp4"), a);
check("has ellipsis in the middle", a.includes("…") && !a.startsWith("…"), a);
check("fits width", m(a) <= 12 * 7, a);
const b = fitMiddle("no-extension-but-quite-long-name", 10 * 7, m);
check("no extension: fits and keeps the end", m(b) <= 70 && b.includes("…") && b.endsWith("name".slice(-3)), b);
const c = fitMiddle("archive.tar.gz", 8 * 7, m);
check("short budget still fits", m(c) <= 8 * 7 || c.length <= 4, c);
const d = fitMiddle("Ünïcödé fïlé nämé.pdf", 9 * 7, m);
check("unicode", m(d) <= 63 && d.endsWith(".pdf"), d);
const e = fitMiddle("x.mp4", 3 * 7, m);
check("never longer than the name", e.length <= "x.mp4".length, e);
console.log(fails ? `${fails} failed` : "tooltips tests passed");
process.exit(fails ? 1 : 0);
