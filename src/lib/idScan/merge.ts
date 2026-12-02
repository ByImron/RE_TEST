// Combines the two independent readings of an ID -- the labelled text on its
// face (lib/passportOcr.ts, Tajik Cyrillic) and the machine readable zone
// (lib/idScan/mrz.ts, Latin, with check digits) -- into one set of fields and,
// for every field, how far it can be trusted. The point is that the person
// reviewing the scan sees which values were verified and which still need
// their eyes, instead of five equally confident-looking guesses.
//
// Type-only imports on purpose: scripts/idscan-selftest.mjs runs this file
// under plain node, which cannot resolve extensionless sibling paths.

import type { ExtractedFields } from "../passportOcr";
import type { ParsedMrz } from "./mrz";

export type FieldKey = keyof ExtractedFields;

/**
 * check    -- read from the MRZ and its check digit passes
 * match    -- two independent readings agree
 * fixed    -- the MRZ digit only passes after correcting characters OCR was unsure of
 * single   -- one reading, nothing to check it against
 * conflict -- the two readings disagree
 */
export type Confidence = "check" | "match" | "fixed" | "single" | "conflict";

export type ScanWarning =
  | { kind: "expired"; date: string }
  | { kind: "mrzMissing" };

export type MergeResult = {
  fields: ExtractedFields;
  confidence: Partial<Record<FieldKey, Confidence>>;
  warnings: ScanWarning[];
};

// ---------------------------------------------------------------- name comparison

// Tajik Cyrillic to Latin, deliberately loose: the exact transliteration table
// the issuing authority uses is not published in anything checked here, so the
// comparison reduces both sides to a coarse alphabet instead of demanding an
// exact spelling.
const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ғ: "g", д: "d", е: "e", ё: "e", ж: "j", з: "z", и: "i", ӣ: "i",
  й: "i", к: "k", қ: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u",
  ӯ: "u", ф: "f", х: "h", ҳ: "h", ч: "c", ҷ: "j", ш: "s", ъ: "", э: "e", ю: "u", я: "a",
};

function reduceLatin(s: string): string {
  return s
    .toLowerCase()
    .replace(/kh/g, "h")
    .replace(/gh/g, "g")
    .replace(/zh/g, "j")
    .replace(/ch/g, "c")
    .replace(/sh/g, "s")
    .replace(/y/g, "i")
    .replace(/q/g, "k")
    .replace(/w/g, "v")
    .replace(/x/g, "h")
    .replace(/[^a-z]/g, "");
}

function reduceAny(s: string): string {
  const lower = s.toLowerCase();
  let latin = "";
  for (const ch of lower) latin += CYR[ch] ?? ch;
  return reduceLatin(latin);
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  if (!a && !b) return 1;
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : 1 - levenshtein(a, b) / longest;
}

/**
 * 0..1: how well the name read from the card face matches the Latin name from
 * the MRZ. Each MRZ word is matched to its closest word on the face (the face
 * also carries the patronymic, the MRZ may not), and the matches are averaged.
 */
export function nameSimilarity(faceName: string, mrzName: string): number {
  const face = faceName.split(/\s+/).map(reduceAny).filter(Boolean);
  const mrz = mrzName.split(/\s+/).map(reduceAny).filter(Boolean);
  if (face.length === 0 || mrz.length === 0) return 0;
  let total = 0;
  for (const word of mrz) total += Math.max(...face.map((f) => similarity(f, word)));
  return total / mrz.length;
}

// ---------------------------------------------------------------- merge

const MATCH_AT = 0.7;
const CONFLICT_BELOW = 0.45;

const compact = (s: string) => s.replace(/[\s-]+/g, "").toUpperCase();

export function mergeScan(face: ExtractedFields, mrz: ParsedMrz | null, now: Date = new Date()): MergeResult {
  const fields: ExtractedFields = { ...face };
  const confidence: Partial<Record<FieldKey, Confidence>> = {};
  const warnings: ScanWarning[] = [];
  for (const key of Object.keys(face) as FieldKey[]) {
    if (face[key]) confidence[key] = "single";
  }

  if (!mrz) {
    warnings.push({ kind: "mrzMissing" });
    return { fields, confidence, warnings };
  }

  // Document number.
  if (mrz.documentNumber) {
    if (mrz.checks.documentNumber) {
      fields.passport = mrz.documentNumber;
      confidence.passport = mrz.repaired.includes("documentNumber") ? "fixed" : "check";
    } else if (!face.passport) {
      fields.passport = mrz.documentNumber;
      confidence.passport = "single";
    } else {
      confidence.passport = compact(face.passport) === compact(mrz.documentNumber) ? "match" : "conflict";
    }
  }

  // Birth date.
  if (mrz.birthDate) {
    if (mrz.checks.birthDate) {
      fields.birth_date = mrz.birthDate;
      confidence.birth_date = mrz.repaired.includes("birthDate") ? "fixed" : "check";
    } else if (!face.birth_date) {
      fields.birth_date = mrz.birthDate;
      confidence.birth_date = "single";
    } else {
      confidence.birth_date = face.birth_date === mrz.birthDate ? "match" : "conflict";
    }
  }

  // Name: the face carries the Tajik spelling that belongs on the contract,
  // the MRZ carries a Latin one. The MRZ is used to judge the face reading and
  // only stands in for it when the face gave nothing.
  const mrzName = [mrz.surname, mrz.givenNames].filter(Boolean).join(" ");
  if (mrzName) {
    if (!face.name) {
      fields.name = mrzName;
      confidence.name = "single";
    } else if (mrz.score >= 3) {
      // The name lines carry no check digit of their own, so they are only
      // worth comparing when the rest of the zone read cleanly. A zone with
      // two failing digits is probably misread throughout, and a "conflict"
      // against garbage would send the person chasing a mistake that is not in
      // the face reading.
      const sim = nameSimilarity(face.name, mrzName);
      confidence.name = sim >= MATCH_AT ? "match" : sim < CONFLICT_BELOW ? "conflict" : "single";
    }
  }

  if (mrz.checks.expiryDate && mrz.expiryDate) {
    const today = now.toISOString().slice(0, 10);
    if (mrz.expiryDate < today) warnings.push({ kind: "expired", date: mrz.expiryDate });
  }

  return { fields, confidence, warnings };
}
