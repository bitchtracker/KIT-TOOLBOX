// Build Windows .ico files from PNG images (PNG-compressed entries, supported since Windows Vista
// and by all browsers). Pure function: no app imports.

export interface IcoEntry {
  size: number; // 1..256
  png: Uint8Array;
}

export function buildIco(entries: IcoEntry[]): Uint8Array<ArrayBuffer> {
  const sorted = [...entries].sort((a, b) => a.size - b.size);
  const header = 6 + 16 * sorted.length;
  const total = header + sorted.reduce((n, e) => n + e.png.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0, true); // reserved
  dv.setUint16(2, 1, true); // type: icon
  dv.setUint16(4, sorted.length, true);
  let offset = header;
  sorted.forEach((e, i) => {
    const d = 6 + i * 16;
    out[d] = e.size >= 256 ? 0 : e.size; // 0 means 256
    out[d + 1] = e.size >= 256 ? 0 : e.size;
    out[d + 2] = 0; // palette colours
    out[d + 3] = 0; // reserved
    dv.setUint16(d + 4, 1, true); // colour planes
    dv.setUint16(d + 6, 32, true); // bits per pixel
    dv.setUint32(d + 8, e.png.length, true);
    dv.setUint32(d + 12, offset, true);
    out.set(e.png, offset);
    offset += e.png.length;
  });
  return out;
}

/** Read back the sizes stored in an .ico (for tests and checks). */
export function icoSizes(bytes: Uint8Array): number[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(0, true) !== 0 || dv.getUint16(2, true) !== 1) throw new Error("not an icon");
  const n = dv.getUint16(4, true);
  return Array.from({ length: n }, (_, i) => bytes[6 + i * 16] || 256);
}
