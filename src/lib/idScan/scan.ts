// The scanning pipeline behind PassportScanner. Everything runs in the
// browser; no image is sent anywhere.
//
//   per photo:   prepare the image (preprocess.ts)  ->  read the whole page
//   if no MRZ:   crop the lower part and read it again with a character
//                whitelist (A-Z 0-9 <), the way an MRZ is meant to be read
//   then:        labelled text -> fields (lib/passportOcr.ts), MRZ -> check
//                digits (mrz.ts), and merge.ts decides what to trust.
//
// Recognition itself is tesseract.js, as before. What changes is what goes in
// (a cleaned-up image at a sensible size, with its resolution declared) and
// what is done with what comes out.

import type Tesseract from "tesseract.js";
import { extractFields } from "@/lib/passportOcr";
import { localOcrPaths } from "./assets";
import { mergeScan, type MergeResult } from "./merge";
import { findMrz, stripMrzLines, type MrzLine, type ParsedMrz } from "./mrz";
import { cropBottom, prepareImage, splitTextBands } from "./preprocess";

export type ScanInput = { side: "front" | "back"; file: File };
export type ScanResult = MergeResult & {
  mrz: ParsedMrz | null;
  /** Everything the recogniser read from the page text, for the "check it yourself" panel. */
  rawText: string;
};

const MRZ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<";
// An MRZ occupies the bottom third of an ID card back and the bottom fifth of
// a passport data page; this leaves room for both and for a sloppy crop.
const MRZ_CROP = 0.45;

function pageToLines(page: Tesseract.Page): MrzLine[] {
  const out: MrzLine[] = [];
  for (const block of page.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        let text = "";
        const conf: number[] = [];
        for (const word of line.words) {
          for (const symbol of word.symbols) {
            for (const ch of symbol.text) {
              text += ch;
              conf.push(symbol.confidence);
            }
          }
        }
        out.push({ text, conf });
      }
    }
  }
  if (out.length === 0) {
    for (const t of page.text.split("\n")) out.push({ text: t, conf: Array(t.length).fill(100) as number[] });
  }
  return out;
}

function fieldCount(text: string): number {
  return Object.values(extractFields(stripMrzLines(text))).filter(Boolean).length;
}

function better(a: ParsedMrz | null, b: ParsedMrz | null): ParsedMrz | null {
  if (!a) return b;
  if (!b) return a;
  return b.score > a.score ? b : a;
}

export async function scanDocument(
  sides: ScanInput[],
  opts: { onProgress?: (percent: number) => void } = {},
): Promise<ScanResult> {
  const { createWorker, PSM } = await import("tesseract.js");
  const paths = await localOcrPaths();

  // Two passes per side at most (page, then MRZ crop); a side that needs only
  // the first still moves the bar by a full step.
  const totalSteps = sides.length * 2;
  let stepsDone = 0;
  const report = (fraction: number) =>
    opts.onProgress?.(Math.min(99, Math.round(((stepsDone + fraction) / totalSteps) * 100)));
  const options = {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === "recognizing text") report(m.progress);
    },
    ...(paths ?? {}),
  };

  // The card prints every field in Tajik and in English. Tajik Cyrillic and
  // Latin are separate scripts, so both models are loaded; the narrower
  // fallbacks only matter if a model fails to download.
  let worker;
  try {
    worker = await createWorker("tgk+eng", 1, options);
  } catch {
    try {
      worker = await createWorker("tgk", 1, options);
    } catch {
      worker = await createWorker("eng", 1, options);
    }
  }

  try {
    // A canvas carries no resolution; without this tesseract assumes about
    // 70 dpi and sizes its text-line search accordingly.
    await worker.setParameters({ user_defined_dpi: "300" });

    const texts: string[] = [];
    const prepared: Array<HTMLCanvasElement | null> = [];
    let mrz: ParsedMrz | null = null;

    // ---- pass 1: the whole page, per side
    for (const input of sides) {
      const prep = await prepareImage(input.file).catch(() => null);
      prepared.push(prep?.canvas ?? null);

      let page = (await worker.recognize(prep?.canvas ?? input.file, { rotateAuto: true }, { text: true, blocks: true })).data;
      let found = findMrz(pageToLines(page));

      // The clean-up is expected to help, not assumed to: if the prepared
      // image gave almost nothing, read the untouched photo too and keep the
      // better of the two.
      if (prep && !found && fieldCount(page.text) < 2) {
        const raw = (await worker.recognize(input.file, { rotateAuto: true }, { text: true, blocks: true })).data;
        const rawFound = findMrz(pageToLines(raw));
        if (rawFound || fieldCount(raw.text) > fieldCount(page.text)) {
          page = raw;
          found = rawFound;
        }
      }
      texts.push(page.text);
      mrz = better(mrz, found);
      stepsDone++;
    }

    // ---- pass 2: MRZ-only read of the lower part, back side first.
    // First line by line (single-line mode, characters limited to what an MRZ
    // can hold), then, if that finds nothing, the whole crop as one block.
    if (!mrz || mrz.score < 3) {
      const order = sides
        .map((s, i) => ({ s, i }))
        .sort((a, b) => Number(b.s.side === "back") - Number(a.s.side === "back"));
      await worker.setParameters({ tessedit_char_whitelist: MRZ_CHARS, tessedit_pageseg_mode: PSM.SINGLE_LINE });
      for (const { i } of order) {
        const canvas = prepared[i];
        if (!canvas) continue;
        const crop = cropBottom(canvas, MRZ_CROP);
        const bandLines: MrzLine[] = [];
        for (const band of splitTextBands(crop, 3)) {
          const { data } = await worker.recognize(band, {}, { text: true, blocks: true });
          bandLines.push(...pageToLines(data));
        }
        mrz = better(mrz, findMrz(bandLines));
        if (mrz && mrz.score >= 3) break;
      }
      if (!mrz || mrz.score < 3) {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
        for (const { i } of order) {
          const canvas = prepared[i];
          if (!canvas) continue;
          const { data } = await worker.recognize(cropBottom(canvas, MRZ_CROP), {}, { text: true, blocks: true });
          mrz = better(mrz, findMrz(pageToLines(data)));
          if (mrz && mrz.score >= 3) break;
        }
      }
      await worker.setParameters({ tessedit_char_whitelist: "", tessedit_pageseg_mode: PSM.AUTO });
    }
    stepsDone = totalSteps;

    const rawText = texts.join("\n\n");
    const merged = mergeScan(extractFields(stripMrzLines(rawText)), mrz);
    return { ...merged, mrz, rawText };
  } finally {
    await worker.terminate();
  }
}
