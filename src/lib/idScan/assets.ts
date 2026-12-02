// Where the recogniser's own files come from.
//
// tesseract.js, left alone, downloads its worker script, its wasm core and the
// language models from the jsDelivr CDN the first time it runs. That is
// fine for a demo and wrong for a tool that tells the user "the photo never
// leaves this device": it needs a third party's server to be reachable, and
// that server sees that a scan happened.
//
// If the app was built with the files bundled -- scripts/copy-ocr-assets.mjs
// copies them into public/ocr/ and writes public/ocr/ready.json only when
// every file is there -- they are used and nothing is fetched from outside.
// If not, tesseract.js falls back to its CDN defaults exactly as before, so a
// checkout that never ran the script still scans.

export type OcrPaths = { workerPath: string; corePath: string; langPath: string };

let cached: Promise<OcrPaths | null> | null = null;

export function localOcrPaths(): Promise<OcrPaths | null> {
  cached ??= (async () => {
    try {
      const res = await fetch("/ocr/ready.json", { cache: "no-store" });
      if (!res.ok) return null;
      // A missing file must read as "not bundled", but a plain `ok` is not
      // enough to tell: the auth proxy answers an unknown path with the login
      // page (status 200, HTML). Only the marker file's own JSON counts.
      const marker: unknown = await res.json();
      if (!marker || !Array.isArray((marker as { langs?: unknown }).langs)) return null;
      const origin = window.location.origin;
      // tesseract.js loads the worker through a blob URL, which needs absolute addresses.
      return {
        workerPath: `${origin}/ocr/worker.min.js`,
        corePath: `${origin}/ocr/core`,
        langPath: `${origin}/ocr/lang`,
      };
    } catch {
      return null;
    }
  })();
  return cached;
}
