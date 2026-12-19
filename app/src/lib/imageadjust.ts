// Shared filter builder for Image Adjust (used by the tool and its live preview).
export function adjustFilters(o: Record<string, any>, W: number, H: number): string[] {
  const vf: string[] = [];
  if (o.look === "gray") vf.push("hue=s=0");
  if (o.look === "sepia") vf.push("colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131");
  if (o.look === "invert") vf.push("format=rgba", "lutrgb=r=negval:g=negval:b=negval");
  const br = Number(o.brightness), co = Number(o.contrast), sa = Number(o.saturation);
  if (br || co || sa !== 100) vf.push(`eq=brightness=${(br / 250).toFixed(3)}:contrast=${(1 + co / 100).toFixed(3)}:saturation=${(sa / 100).toFixed(3)}`);
  if (o.sharpen !== "off") vf.push(o.sharpen === "strong" ? "unsharp=5:5:1.6" : "unsharp=5:5:0.8");
  if (Number(o.blur) > 0) vf.push(`gblur=sigma=${(Number(o.blur) * Math.max(W, H)) / 1500}`);
  const b = Number(o.border);
  if (b > 0) vf.push("format=rgba", `pad=iw+${2 * b}:ih+${2 * b}:${b}:${b}:color=${String(o.borderColor || "#ffffff").replace("#", "0x")}`);
  const rPct = Number(o.radius);
  if (rPct > 0) {
    const R = `(min(W,H)*${(rPct / 100).toFixed(3)}/2)`;
    // alpha = 0 outside the rounded rectangle
    vf.push("format=rgba", `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*lte(hypot(max(0,abs(X-W/2+0.5)-(W/2-${R})),max(0,abs(Y-H/2+0.5)-(H/2-${R}))),${R})'`);
  }
  return vf;
}

/** Output format for Image Adjust: rounded corners switch to PNG (or WebP) so they can be transparent. */
export function adjustFormat(origFmt: string, radius: number): string {
  if (Number(radius) > 0 && origFmt !== "webp") return "png";
  return origFmt;
}
