// Copies the text recogniser's own files into public/ocr/ so the passport
// scanner can run without fetching anything from a CDN (see
// src/lib/idScan/assets.ts for why that matters).
//
//   public/ocr/worker.min.js            from tesseract.js
//   public/ocr/core/*.wasm.js           from tesseract.js-core (engine variants)
//   public/ocr/lang/<lang>.traineddata.gz   from @tesseract.js-data/<lang>
//   public/ocr/ready.json               written LAST, only when everything above is in place
//
// The app treats a missing ready.json as "not bundled" and falls back to the
// CDN, so this script never has to succeed: it exits 0 whatever it finds and
// is safe to run before every `dev` and `build` on any machine, including a host that
// installs without the language packages.
//
// The language data lives in separate npm packages, one per language:
//   npm install @tesseract.js-data/tgk @tesseract.js-data/eng
// Variant used: 4.0.0_best_int (what tesseract.js itself loads for an
// LSTM-only worker), so scanning gives the same results as with the CDN copy.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "ocr");
const LANGS = ["tgk", "eng"];
const LANG_VARIANT = "4.0.0_best_int";

function note(msg) {
  console.log(`[ocr-assets] ${msg}`);
}

try {
  const worker = join(root, "node_modules", "tesseract.js", "dist", "worker.min.js");
  const coreDir = join(root, "node_modules", "tesseract.js-core");
  if (!existsSync(worker) || !existsSync(coreDir)) {
    note("tesseract.js is not installed; skipping (the scanner will use its CDN defaults).");
    process.exit(0);
  }

  const missing = LANGS.filter(
    (l) => !existsSync(join(root, "node_modules", "@tesseract.js-data", l, LANG_VARIANT, `${l}.traineddata.gz`)),
  );
  if (missing.length > 0) {
    note(
      `language data not installed for: ${missing.join(", ")}. Skipping; the scanner will use its CDN defaults. ` +
        `To bundle it: npm install ${missing.map((l) => `@tesseract.js-data/${l}`).join(" ")}`,
    );
    process.exit(0);
  }

  // Runs before every `dev` and `build`; when the same package versions were
  // already copied there is nothing to do.
  const version = (pkg) => {
    try {
      return JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")).version;
    } catch {
      return null;
    }
  };
  const signature = ["tesseract.js", "tesseract.js-core", ...LANGS.map((l) => `@tesseract.js-data/${l}`)]
    .map((pkg) => `${pkg}@${version(pkg)}`)
    .join(" ");
  try {
    const previous = JSON.parse(readFileSync(join(out, "ready.json"), "utf8"));
    if (previous.signature === signature) process.exit(0);
  } catch {
    // no marker yet, or unreadable -- copy
  }

  // Start clean so a removed engine variant does not linger.
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "core"), { recursive: true });
  mkdirSync(join(out, "lang"), { recursive: true });

  copyFileSync(worker, join(out, "worker.min.js"));
  const cores = readdirSync(coreDir).filter((f) => /^tesseract-core.*\.wasm\.js$/.test(f));
  for (const f of cores) copyFileSync(join(coreDir, f), join(out, "core", f));
  for (const l of LANGS) {
    copyFileSync(
      join(root, "node_modules", "@tesseract.js-data", l, LANG_VARIANT, `${l}.traineddata.gz`),
      join(out, "lang", `${l}.traineddata.gz`),
    );
  }

  writeFileSync(join(out, "ready.json"), JSON.stringify({ langs: LANGS, core: cores.length, signature }) + "\n");
  note(`bundled worker, ${cores.length} engine files and ${LANGS.join("+")} into public/ocr/`);
} catch (err) {
  note(`skipped: ${err instanceof Error ? err.message : err}`);
}
process.exit(0);
