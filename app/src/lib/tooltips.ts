// Shared text-fitting helpers (Phase 5A): a tooltip for any text that gets cut with an ellipsis, and a Svelte
// action that shortens long file names in the middle ("very-long-na…me.mp4").

/** Set the full text as a tooltip on truncated elements (ellipsis / line clamp) the first time they are hovered. */
export function installAutoTitles(): () => void {
  const handler = (e: MouseEvent) => {
    let el = e.target as Element | null;
    for (let i = 0; el && i < 4; el = el.parentElement, i++) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.hasAttribute("title")) return;
      const cs = getComputedStyle(el);
      const clamped = cs.webkitLineClamp !== "none" && cs.webkitLineClamp !== "" && el.scrollHeight > el.clientHeight + 1;
      const ellipsed = cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1;
      if (clamped || ellipsed) {
        const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (t) el.setAttribute("title", t);
        return;
      }
    }
  };
  document.addEventListener("mouseover", handler, true);
  return () => document.removeEventListener("mouseover", handler, true);
}

let ctx: CanvasRenderingContext2D | null = null;

/** The longest "start…end" form of `name` (keeping the extension) whose width fits `width` px. */
export function fitMiddle(name: string, width: number, measure: (s: string) => number): string {
  if (measure(name) <= width) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 9 ? name.length - dot : 0;
  const tail = Math.min(name.length - 1, ext + 3);
  const tailText = name.slice(name.length - tail);
  let lo = 0, hi = Math.max(0, name.length - tail - 1);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(name.slice(0, mid) + "…" + tailText) <= width) lo = mid;
    else hi = mid - 1;
  }
  return name.slice(0, lo) + "…" + tailText;
}

/** `<span class="grow cut" use:midcut={name}></span>`: shows the name, shortened in the middle when it doesn't fit. */
export function midcut(node: HTMLElement, name: string) {
  let full = name;
  const fit = () => {
    const w = node.clientWidth;
    if (!w) {
      node.textContent = full;
      return;
    }
    const cs = getComputedStyle(node);
    ctx ??= document.createElement("canvas").getContext("2d");
    if (!ctx) {
      node.textContent = full;
      return;
    }
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const m = (s: string) => ctx!.measureText(s).width;
    const text = fitMiddle(full, w - 1, m);
    node.textContent = text;
    if (text !== full) node.setAttribute("title", full);
    else if (node.getAttribute("title") === full) node.removeAttribute("title");
  };
  node.textContent = full;
  const ro = new ResizeObserver(fit);
  ro.observe(node);
  fit();
  return {
    update(next: string) {
      full = next;
      fit();
    },
    destroy() {
      ro.disconnect();
    },
  };
}
