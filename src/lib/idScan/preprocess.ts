// Image preparation for the ID scanner, run in the browser on a canvas before
// the text recogniser sees the photo. Written against what the tesseract
// documentation asks for (https://tesseract-ocr.github.io/tessdoc/ImproveQuality.html):
// text of a legible size (resolution of roughly 300 dpi), dark text on an even
// light background, a small white border, and an orientation the photo itself
// declares being respected. A phone photo of a laminated card with a hologram
// and an uneven light is the opposite of all of that.
//
// What it does, in order:
//   1. decodes the file honouring its EXIF rotation (createImageBitmap),
//   2. scales it so the long side is about TARGET_LONG pixels,
//   3. flattens uneven lighting: every pixel is divided by the local average
//      brightness around it (shadows and gradients disappear, text stays dark),
//   4. stretches the contrast between the 1st and 99th brightness percentile,
//   5. adds a white border.
// It deliberately does NOT binarise: tesseract's own thresholding sees the
// flattened grey image, which keeps thin strokes that a global threshold on a
// photo would eat.

export type Prepared = { canvas: HTMLCanvasElement; width: number; height: number };

const TARGET_LONG = 2000;
const MAX_SCALE_UP = 2.5;
const BORDER = 12;
// Cell size of the lighting estimate. Larger than a character, smaller than the card.
const CELL = 40;

async function decode(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Older Safari rejects the options bag.
    return await createImageBitmap(file);
  }
}

function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export async function prepareImage(file: Blob): Promise<Prepared> {
  const bitmap = await decode(file);
  const longSide = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(MAX_SCALE_UP, TARGET_LONG / longSide);
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const work = newCanvas(w, h);
  const ctx = work.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  const img = ctx.getImageData(0, 0, w, h);
  const px = img.data;
  const n = w * h;

  // Brightness (Rec. 601 luma) per pixel.
  const gray = new Uint8ClampedArray(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    gray[i] = (px[p] * 299 + px[p + 1] * 587 + px[p + 2] * 114) / 1000;
  }

  // Local average brightness on a coarse grid.
  const gw = Math.ceil(w / CELL);
  const gh = Math.ceil(h / CELL);
  const sum = new Float32Array(gw * gh);
  const cnt = new Uint32Array(gw * gh);
  for (let y = 0; y < h; y++) {
    const row = Math.floor(y / CELL) * gw;
    for (let x = 0; x < w; x++) {
      const cell = row + Math.floor(x / CELL);
      sum[cell] += gray[y * w + x];
      cnt[cell]++;
    }
  }
  for (let i = 0; i < sum.length; i++) sum[i] = cnt[i] ? sum[i] / cnt[i] : 255;

  // Divide by the bilinearly interpolated local average, centred on ~210 so the
  // paper lands light grey and ink lands well below it.
  const flat = new Uint8ClampedArray(n);
  const hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / CELL - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / CELL - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const tx = fx - x0;
      const top = sum[y0 * gw + x0] * (1 - tx) + sum[y0 * gw + x1] * tx;
      const bottom = sum[y1 * gw + x0] * (1 - tx) + sum[y1 * gw + x1] * tx;
      const bg = Math.max(1, top * (1 - ty) + bottom * ty);
      const v = Math.min(255, (gray[y * w + x] / bg) * 210);
      flat[y * w + x] = v;
      hist[v | 0]++;
    }
  }

  // Percentile stretch.
  const lowAt = n * 0.01;
  const highAt = n * 0.99;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowAt) {
      lo = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= highAt) {
      hi = v;
      break;
    }
  }
  const span = Math.max(1, hi - lo);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const v = ((flat[i] - lo) * 255) / span;
    px[p] = px[p + 1] = px[p + 2] = v;
    px[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  const out = newCanvas(w + BORDER * 2, h + BORDER * 2);
  const octx = out.getContext("2d");
  if (!octx) throw new Error("canvas unavailable");
  octx.fillStyle = "#fff";
  octx.fillRect(0, 0, out.width, out.height);
  octx.drawImage(work, BORDER, BORDER);
  return { canvas: out, width: out.width, height: out.height };
}

/**
 * Cuts a prepared (grey, flattened) canvas into its last `maxBands` lines of
 * text, each as its own canvas. Rows are classed as ink or not from how many
 * dark pixels they hold; runs of ink rows are the lines. An MRZ is the bottom
 * block of printing on a card or a passport page, so the last two or three
 * lines found are the zone, and reading them one line at a time (tesseract's
 * single-line mode) is steadier than asking it to find the lines itself.
 */
export function splitTextBands(src: HTMLCanvasElement, maxBands: number): HTMLCanvasElement[] {
  const ctx = src.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  const { width: w, height: h } = src;
  const px = ctx.getImageData(0, 0, w, h).data;
  const ink = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let dark = 0;
    for (let x = 0, p = y * w * 4; x < w; x++, p += 4) if (px[p] < 110) dark++;
    ink[y] = dark / w;
  }
  const isInk = (y: number) => ink[y] > 0.012;

  const runs: Array<[number, number]> = [];
  let start = -1;
  let gap = 0;
  for (let y = 0; y < h; y++) {
    if (isInk(y)) {
      if (start < 0) start = y;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap > 6) {
        runs.push([start, y - gap]);
        start = -1;
        gap = 0;
      }
    }
  }
  if (start >= 0) runs.push([start, h - 1 - gap]);

  // Lines of printing are tens of pixels tall; specks and long dark edges are not.
  const lines = runs.filter(([a, b]) => b - a + 1 >= 14 && b - a + 1 <= h / 2);
  const bands: HTMLCanvasElement[] = [];
  for (const [a, b] of lines.slice(-maxBands)) {
    const pad = 10;
    const top = Math.max(0, a - pad);
    const bottom = Math.min(h, b + 1 + pad);
    const out = newCanvas(w, bottom - top);
    const octx = out.getContext("2d");
    if (!octx) continue;
    octx.fillStyle = "#fff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(src, 0, top, w, bottom - top, 0, 0, w, bottom - top);
    bands.push(out);
  }
  return bands;
}

/** The lower part of an already prepared image -- where an MRZ sits -- with its own border. */
export function cropBottom(src: HTMLCanvasElement, fraction: number): HTMLCanvasElement {
  const srcH = src.height - BORDER;
  const cropH = Math.max(1, Math.round(srcH * fraction));
  const out = newCanvas(src.width, cropH + BORDER);
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(src, 0, srcH - cropH, src.width, cropH, 0, 0, src.width, cropH);
  return out;
}
