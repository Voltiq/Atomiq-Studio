import { t } from "./i18n";
/**
 * Saving an on-screen SVG (ER diagram, chart) as a file: colours written out
 * so it stands alone, and a PNG rendered from it.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const STYLE_PROPS = ["fill", "stroke", "stroke-width", "stroke-dasharray", "opacity", "font-family", "font-size", "font-weight", "letter-spacing"];

/**
 * The diagram as a file of its own: every table in view at 100%, colours
 * written out (the page's CSS variables don't travel with the file).
 */
export function standaloneSvg(svg: SVGSVGElement, b: Box, background: string): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const source = [svg, ...svg.querySelectorAll("*")];
  const target = [clone, ...clone.querySelectorAll("*")];
  source.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const style = STYLE_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";");
    target[i].setAttribute("style", style);
    target[i].removeAttribute("class");
  });
  // A pan / zoom transform on the root group is for the screen only.
  clone.querySelector("[data-root]")?.setAttribute("transform", "");
  clone.querySelectorAll("title").forEach((t) => t.remove());
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("viewBox", `${b.x} ${b.y} ${b.w} ${b.h}`);
  clone.setAttribute("width", String(Math.ceil(b.w)));
  clone.setAttribute("height", String(Math.ceil(b.h)));
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", String(b.x));
  rect.setAttribute("y", String(b.y));
  rect.setAttribute("width", String(b.w));
  rect.setAttribute("height", String(b.h));
  rect.setAttribute("fill", background);
  clone.insertBefore(rect, clone.firstChild);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

export async function rasterize(svgText: string, b: Box, scale: number): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(t("The diagram couldn't be turned into an image.")));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(b.w * scale);
    canvas.height = Math.ceil(b.h * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(t("Drawing isn't available."));
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, b.w, b.h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error(t("The image couldn't be encoded."));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
