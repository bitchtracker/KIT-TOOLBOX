// Read a document from disk into DocText (PDF through pdf.js, the rest through doctext.ts).
import { baseName, extOf, readFile } from "./backend";
import { DOC_EXT, pageSections, textSections, type DocText } from "./doctext";
import { loadPdfJs } from "./tools/pdf";

export async function loadDocument(path: string, onProgress?: (done: number, total: number) => void): Promise<DocText> {
  const kind = extOf(path);
  const name = baseName(path);
  if (!DOC_EXT.includes(kind)) throw new Error(`${name}: Kit can read TXT, MD, DOCX, PDF, SRT and VTT files here.`);
  if (kind === "pdf") {
    const doc = await loadPdfJs(path);
    try {
      const pages: string[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        pages.push(tc.items.map((it) => ("str" in it ? it.str + (it.hasEOL ? "\n" : "") : "")).join(""));
        page.cleanup();
        onProgress?.(i, doc.numPages);
      }
      const sections = pageSections(pages);
      if (!sections.length) throw new Error(`${name} has no text layer (it looks scanned). Run “Make PDF Searchable” on it first.`);
      return { name, kind, sections };
    } finally {
      void doc.destroy();
    }
  }
  let sections;
  try {
    sections = await textSections(kind, await readFile(path));
  } catch (e) {
    throw new Error(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!sections.length) throw new Error(`${name} has no text.`);
  return { name, kind, sections };
}
