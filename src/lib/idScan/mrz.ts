// ICAO Doc 9303 machine readable zone (MRZ): find it in OCR output, repair the
// characters OCR typically confuses, and verify the result with the check
// digits.
//
// Why this exists: the printed text of an ID is read by a general-purpose OCR
// and any single wrong digit in a document number or a birth date goes into a
// contract unnoticed. The MRZ is the one place on the document that carries
// its own error detection -- a check digit after the document number, the
// birth date and the expiry date, plus a composite digit over all of them --
// so a field that passes is verified, not merely "looks right".
//
// Formats handled (ICAO 9303 parts 4-6): TD1 (ID card, 3 x 30), TD2 (2 x 36),
// TD3 (passport book, 2 x 44). The check-digit rule is the same for all of
// them: characters become numbers (digits as is, A-Z = 10-35, "<" = 0), are
// multiplied by the repeating weights 7, 3, 1, summed, and the check digit is
// the sum modulo 10.
//
// Pure functions with no DOM and no runtime imports, so scripts/idscan-selftest.mjs
// can exercise them under plain node.
//
// Not confirmed against a real Tajik ID card yet: that its back carries a TD1
// MRZ is an inference, not a verified fact (see the audit report). Everything
// here is the generic ICAO layout and degrades to "no MRZ found" when absent.

export type MrzFormat = "TD1" | "TD2" | "TD3";
export type MrzField = "documentNumber" | "birthDate" | "expiryDate" | "personalNumber";

/** One OCR line. `conf` holds tesseract's 0..100 confidence per character (100 when unknown). */
export type MrzLine = { text: string; conf: number[] };

export type ParsedMrz = {
  format: MrzFormat;
  lines: string[];
  documentCode: string;
  issuingState: string;
  nationality: string;
  documentNumber: string;
  surname: string;
  givenNames: string;
  sex: "M" | "F" | "X" | "";
  birthDate: string | null;
  expiryDate: string | null;
  optionalData: string;
  checks: {
    documentNumber: boolean;
    birthDate: boolean;
    expiryDate: boolean;
    composite: boolean;
    /** null when the format has no personal-number check digit or the field is empty. */
    personalNumber: boolean | null;
  };
  /** Fields whose characters were corrected so that the check digit passes. */
  repaired: MrzField[];
  /** How many of documentNumber / birthDate / expiryDate / composite pass, 0..4. */
  score: number;
};

// ---------------------------------------------------------------- check digits

const WEIGHTS = [7, 3, 1];

function charValue(c: string): number {
  if (c === "<") return 0;
  if (c >= "0" && c <= "9") return c.charCodeAt(0) - 48;
  if (c >= "A" && c <= "Z") return c.charCodeAt(0) - 55;
  return Number.NaN;
}

/** The ICAO check digit of a field, or null if it holds a character outside 0-9 A-Z <. */
export function checkDigit(field: string): number | null {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    const v = charValue(field[i]);
    if (Number.isNaN(v)) return null;
    sum += v * WEIGHTS[i % 3];
  }
  return sum % 10;
}

function digitMatches(field: string, digitChar: string | undefined): boolean {
  if (digitChar === undefined) return false;
  const d = checkDigit(field);
  return d !== null && digitChar === String(d);
}

// ---------------------------------------------------------------- layouts

type FieldDef = { key: MrzField; line: number; from: number; to: number }; // check digit sits at index `to`

type Layout = {
  format: MrzFormat;
  lineCount: number;
  len: number;
  /** Per line, one class char per position: A letters, N digits, X anything, S sex. */
  classes: string[];
  fields: FieldDef[];
  /** Line and index of the composite check digit, and what it covers. */
  compositeAt: { line: number; idx: number };
  composite: (l: string[]) => string;
  /** Where the personal / optional data of the document-number-overflow rule lives. */
  optional: { line: number; from: number; to: number };
  nameLine: number;
  nameFrom: number;
  /** [line, from, to] of the document code, issuing state, nationality, sex index. */
  doc: { line: number; from: number; to: number };
  issuer: { line: number; from: number; to: number };
  nat: { line: number; from: number; to: number };
  sexAt: { line: number; idx: number };
  dobAt: { line: number; from: number; to: number };
  expAt: { line: number; from: number; to: number };
  docNumberAt: { line: number; from: number; to: number };
};

const rep = (c: string, n: number) => c.repeat(n);

const TD1: Layout = {
  format: "TD1",
  lineCount: 3,
  len: 30,
  classes: [
    "AA" + "AAA" + rep("X", 9) + "N" + rep("X", 15),
    rep("N", 6) + "N" + "S" + rep("N", 6) + "N" + "AAA" + rep("X", 11) + "N",
    rep("A", 30),
  ],
  fields: [
    { key: "documentNumber", line: 0, from: 5, to: 14 },
    { key: "birthDate", line: 1, from: 0, to: 6 },
    { key: "expiryDate", line: 1, from: 8, to: 14 },
  ],
  compositeAt: { line: 1, idx: 29 },
  composite: (l) => l[0].slice(5, 30) + l[1].slice(0, 7) + l[1].slice(8, 15) + l[1].slice(18, 29),
  optional: { line: 0, from: 15, to: 30 },
  nameLine: 2,
  nameFrom: 0,
  doc: { line: 0, from: 0, to: 2 },
  issuer: { line: 0, from: 2, to: 5 },
  nat: { line: 1, from: 15, to: 18 },
  sexAt: { line: 1, idx: 7 },
  dobAt: { line: 1, from: 0, to: 6 },
  expAt: { line: 1, from: 8, to: 14 },
  docNumberAt: { line: 0, from: 5, to: 14 },
};

const TD2: Layout = {
  format: "TD2",
  lineCount: 2,
  len: 36,
  classes: [
    "AA" + "AAA" + rep("A", 31),
    rep("X", 9) + "N" + "AAA" + rep("N", 6) + "N" + "S" + rep("N", 6) + "N" + rep("X", 7) + "N",
  ],
  fields: [
    { key: "documentNumber", line: 1, from: 0, to: 9 },
    { key: "birthDate", line: 1, from: 13, to: 19 },
    { key: "expiryDate", line: 1, from: 21, to: 27 },
  ],
  compositeAt: { line: 1, idx: 35 },
  composite: (l) => l[1].slice(0, 10) + l[1].slice(13, 20) + l[1].slice(21, 35),
  optional: { line: 1, from: 28, to: 35 },
  nameLine: 0,
  nameFrom: 5,
  doc: { line: 0, from: 0, to: 2 },
  issuer: { line: 0, from: 2, to: 5 },
  nat: { line: 1, from: 10, to: 13 },
  sexAt: { line: 1, idx: 20 },
  dobAt: { line: 1, from: 13, to: 19 },
  expAt: { line: 1, from: 21, to: 27 },
  docNumberAt: { line: 1, from: 0, to: 9 },
};

const TD3: Layout = {
  format: "TD3",
  lineCount: 2,
  len: 44,
  classes: [
    "AA" + "AAA" + rep("A", 39),
    rep("X", 9) + "N" + "AAA" + rep("N", 6) + "N" + "S" + rep("N", 6) + "N" + rep("X", 14) + "N" + "N",
  ],
  fields: [
    { key: "documentNumber", line: 1, from: 0, to: 9 },
    { key: "birthDate", line: 1, from: 13, to: 19 },
    { key: "expiryDate", line: 1, from: 21, to: 27 },
    { key: "personalNumber", line: 1, from: 28, to: 42 },
  ],
  compositeAt: { line: 1, idx: 43 },
  composite: (l) => l[1].slice(0, 10) + l[1].slice(13, 20) + l[1].slice(21, 43),
  optional: { line: 1, from: 28, to: 42 },
  nameLine: 0,
  nameFrom: 5,
  doc: { line: 0, from: 0, to: 2 },
  issuer: { line: 0, from: 2, to: 5 },
  nat: { line: 1, from: 10, to: 13 },
  sexAt: { line: 1, idx: 20 },
  dobAt: { line: 1, from: 13, to: 19 },
  expAt: { line: 1, from: 21, to: 27 },
  docNumberAt: { line: 1, from: 0, to: 9 },
};

const LAYOUTS = [TD1, TD2, TD3];

// ---------------------------------------------------------------- normalising OCR text

// OCR run without a character whitelist often returns Cyrillic look-alikes for
// Latin capitals; these fold back to the Latin letter the MRZ actually holds.
const CYRILLIC_LOOKALIKE: Record<string, string> = {
  А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X",
  І: "I", Ѕ: "S", Ј: "J",
};
const FILLER_LOOKALIKE = "«‹〈《＜";

export function normalizeLine(line: MrzLine): MrzLine {
  const text: string[] = [];
  const conf: number[] = [];
  for (let i = 0; i < line.text.length; i++) {
    let c = line.text[i];
    if (/\s/.test(c)) continue;
    if (FILLER_LOOKALIKE.includes(c)) c = "<";
    c = c.toUpperCase();
    c = CYRILLIC_LOOKALIKE[c] ?? c;
    if (!/[A-Z0-9<]/.test(c)) continue;
    text.push(c);
    conf.push(line.conf[i] ?? 100);
  }
  return { text: text.join(""), conf };
}

function isMrzLike(line: MrzLine): boolean {
  const n = line.text.length;
  if (n < 26 || n > 48) return false;
  const fillers = (line.text.match(/</g) ?? []).length;
  const digits = (line.text.match(/\d/g) ?? []).length;
  return fillers >= 2 || digits >= 8;
}

// "<" is routinely read as K, C, L, S, X or E; a long run of the same one of
// those cannot be a name, so it is a filler run.
function fixFillerNoise(line: MrzLine): MrzLine {
  const text = line.text
    .replace(/([KCLSXE])\1{2,}/g, (m) => "<".repeat(m.length))
    .replace(/[KCLSXE]{5,}/g, (m) => "<".repeat(m.length));
  return { text, conf: line.conf };
}

// OCR miscounts long filler runs by one or two more often than anything else.
// Resize the longest "<" run to hit the exact line length; a miss of more than
// three characters is not a filler-count problem and the candidate is dropped.
function fitLength(line: MrzLine, target: number): MrzLine | null {
  const diff = line.text.length - target;
  if (diff === 0) return line;
  if (Math.abs(diff) > 3) return null;
  let start = -1;
  let len = 0;
  for (let i = 0; i < line.text.length; ) {
    if (line.text[i] !== "<") {
      i++;
      continue;
    }
    let j = i;
    while (j < line.text.length && line.text[j] === "<") j++;
    if (j - i > len) {
      start = i;
      len = j - i;
    }
    i = j;
  }
  const text = line.text.split("");
  const conf = line.conf.slice();
  if (diff > 0) {
    if (len < diff) return null;
    text.splice(start, diff);
    conf.splice(start, diff);
  } else {
    const at = len > 0 ? start : text.length;
    const add = -diff;
    text.splice(at, 0, ...Array(add).fill("<"));
    conf.splice(at, 0, ...Array(add).fill(100));
  }
  return { text: text.join(""), conf };
}

// ---------------------------------------------------------------- per-position repair

const TO_DIGIT: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", B: "8", G: "6" };
const TO_ALPHA: Record<string, string> = { "0": "O", "1": "I", "2": "Z", "5": "S", "8": "B", "6": "G" };

function applyClasses(text: string, classes: string): string {
  const out = text.split("");
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    const k = classes[i];
    if (k === "N" && /[A-Z]/.test(c)) out[i] = TO_DIGIT[c] ?? c;
    else if (k === "A" && /\d/.test(c)) out[i] = TO_ALPHA[c] ?? c;
  }
  return out.join("");
}

// Characters OCR mixes up. Used only to try alternatives at positions where
// tesseract itself was unsure, never as a blind search.
const CONFUSABLE: Record<string, string> = {
  "0": "OQD86", O: "0QD", Q: "0O", D: "0O",
  "1": "IL7", I: "1L", L: "1I",
  "2": "Z7", Z: "2",
  "3": "8",
  "5": "S6", S: "5",
  "6": "G05", G: "6",
  "7": "1T", T: "7",
  "8": "B30", B: "8",
  "9": "0",
  U: "V", V: "U",
};
const LOW_CONF = 75;

function fieldPasses(lines: string[], def: FieldDef): boolean {
  const l = lines[def.line];
  const value = l.slice(def.from, def.to);
  // An empty personal number has nothing to verify.
  if (def.key === "personalNumber" && /^<*$/.test(value)) return true;
  return digitMatches(value, l[def.to]);
}

// For a field whose check digit fails, try replacing the characters tesseract
// was least sure about with look-alikes. A repair is accepted only if exactly
// one candidate (at the fewest edits) makes the digit pass -- a mod-10 check
// passes by luck one time in ten, so an ambiguous result is not a result.
function repairField(lines: string[], conf: number[][], layout: Layout, def: FieldDef): string[] | null {
  const confLine = conf[def.line];
  const positions: number[] = [];
  for (let p = def.from; p <= def.to; p++) if ((confLine[p] ?? 100) < LOW_CONF) positions.push(p);
  positions.sort((a, b) => (confLine[a] ?? 100) - (confLine[b] ?? 100));
  const cand = positions.slice(0, 4);
  if (cand.length === 0) return null;
  const classes = layout.classes[def.line];

  const alternativesAt = (p: number): string[] => {
    const ch = lines[def.line][p];
    const options = (CONFUSABLE[ch] ?? "").split("");
    const k = classes[p];
    return options.filter((o) => (k === "N" ? /\d/.test(o) : k === "A" ? /[A-Z]/.test(o) : true));
  };
  const withEdit = (edits: Array<[number, string]>): string[] => {
    const next = lines.slice();
    const chars = next[def.line].split("");
    for (const [p, ch] of edits) chars[p] = ch;
    next[def.line] = chars.join("");
    return next;
  };

  for (let size = 1; size <= 2; size++) {
    const passing: string[][] = [];
    if (size === 1) {
      for (const p of cand) for (const alt of alternativesAt(p)) {
        const next = withEdit([[p, alt]]);
        if (fieldPasses(next, def)) passing.push(next);
      }
    } else {
      for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
        for (const altA of alternativesAt(cand[a])) for (const altB of alternativesAt(cand[b])) {
          const next = withEdit([[cand[a], altA], [cand[b], altB]]);
          if (fieldPasses(next, def)) passing.push(next);
        }
      }
    }
    if (passing.length === 1) return passing[0];
    if (passing.length > 1) return null;
  }
  return null;
}

// ---------------------------------------------------------------- parsing

function parseMrzDate(yymmdd: string, kind: "birth" | "expiry", now: Date): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  const dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  // Two-digit years: a birth date cannot be in the future, an expiry date is never before 2000.
  const century = kind === "birth" ? (yy > now.getFullYear() % 100 ? 1900 : 2000) : 2000;
  const year = century + yy;
  const probe = new Date(Date.UTC(year, mm - 1, dd));
  if (probe.getUTCMonth() !== mm - 1) return null;
  return `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function cleanName(s: string): string {
  return s.replace(/</g, " ").replace(/\s+/g, " ").trim();
}

function parseLines(lines: string[], layout: Layout, repaired: MrzField[], now: Date): ParsedMrz {
  const slice = (a: { line: number; from: number; to: number }) => lines[a.line].slice(a.from, a.to);

  // A document number longer than nine characters sets the check-digit slot to
  // "<" and continues at the start of the optional data, ending in the digit.
  const dn = layout.docNumberAt;
  const overflowSlot = lines[dn.line][dn.to];
  let documentNumber = slice(dn);
  let documentCheck: boolean;
  let optionalData = lines[layout.optional.line].slice(layout.optional.from, layout.optional.to);
  if (overflowSlot === "<") {
    const ext = optionalData.split("<")[0];
    const full = documentNumber + ext.slice(0, -1);
    documentCheck = ext.length > 1 && digitMatches(full, ext.slice(-1));
    documentNumber = full;
    optionalData = optionalData.slice(ext.length);
  } else {
    documentCheck = digitMatches(documentNumber, overflowSlot);
  }
  documentNumber = documentNumber.replace(/</g, "");

  const birth = slice(layout.dobAt);
  const expiry = slice(layout.expAt);
  const birthCheck = digitMatches(birth, lines[layout.dobAt.line][layout.dobAt.to]);
  const expiryCheck = digitMatches(expiry, lines[layout.expAt.line][layout.expAt.to]);

  const compositeDigit = lines[layout.compositeAt.line][layout.compositeAt.idx];
  const compositeCheck = digitMatches(layout.composite(lines), compositeDigit);

  let personalNumber: boolean | null = null;
  const pn = layout.fields.find((f) => f.key === "personalNumber");
  if (pn) {
    const value = lines[pn.line].slice(pn.from, pn.to);
    personalNumber = /^<*$/.test(value) ? null : digitMatches(value, lines[pn.line][pn.to]);
  }

  const nameField = lines[layout.nameLine].slice(layout.nameFrom);
  const sep = nameField.indexOf("<<");
  const surname = cleanName(sep >= 0 ? nameField.slice(0, sep) : nameField);
  const givenNames = cleanName(sep >= 0 ? nameField.slice(sep + 2) : "");

  const sexChar = lines[layout.sexAt.line][layout.sexAt.idx];
  const checks = { documentNumber: documentCheck, birthDate: birthCheck, expiryDate: expiryCheck, composite: compositeCheck, personalNumber };
  return {
    format: layout.format,
    lines,
    documentCode: slice(layout.doc).replace(/</g, ""),
    issuingState: slice(layout.issuer).replace(/</g, ""),
    nationality: slice(layout.nat).replace(/</g, ""),
    documentNumber,
    surname,
    givenNames,
    sex: sexChar === "M" || sexChar === "F" || sexChar === "X" ? sexChar : "",
    birthDate: parseMrzDate(birth, "birth", now),
    expiryDate: parseMrzDate(expiry, "expiry", now),
    optionalData: cleanName(optionalData),
    checks,
    repaired,
    score: [documentCheck, birthCheck && !!parseMrzDate(birth, "birth", now), expiryCheck && !!parseMrzDate(expiry, "expiry", now), compositeCheck].filter(Boolean).length,
  };
}

// The commonest OCR slip in a document number is the letter O (or I, S, B, Z)
// for the digit next to it. Alphanumeric fields cannot be corrected position by
// position (a letter is allowed there), so try the few wholesale readings a
// person would -- and accept one only when the field's own check digit AND the
// composite digit, which covers the field as well, both pass. Either alone
// passes by luck one time in ten; both together one time in a hundred.
function bulkVariants(value: string): string[] {
  const digits = (s: string) => s.replace(/[OQD]/g, "0").replace(/[IL]/g, "1").replace(/Z/g, "2").replace(/S/g, "5").replace(/G/g, "6").replace(/B/g, "8");
  const variants = [
    value.replace(/O/g, "0"),
    value.charAt(0) + digits(value.slice(1)),
    digits(value),
  ];
  return [...new Set(variants)].filter((v) => v !== value);
}

function bulkRepair(lines: string[], layout: Layout, def: FieldDef): string[] | null {
  const line = lines[def.line];
  for (const variant of bulkVariants(line.slice(def.from, def.to))) {
    const next = lines.slice();
    next[def.line] = line.slice(0, def.from) + variant + line.slice(def.to);
    const composite = next[layout.compositeAt.line][layout.compositeAt.idx];
    if (fieldPasses(next, def) && digitMatches(layout.composite(next), composite)) return next;
  }
  return null;
}

function parseGroup(group: MrzLine[], layout: Layout, now: Date): ParsedMrz {
  let lines = group.map((l, i) => applyClasses(l.text, layout.classes[i]));
  const conf = group.map((l) => l.conf);
  const repaired: MrzField[] = [];
  for (const def of layout.fields) {
    if (fieldPasses(lines, def)) continue;
    // Documents with an overflowing number put "<" in the slot -- not repairable here.
    if (def.key === "documentNumber" && lines[def.line][def.to] === "<") continue;
    const bulk = def.key === "documentNumber" || def.key === "personalNumber" ? bulkRepair(lines, layout, def) : null;
    if (bulk) {
      lines = bulk;
      repaired.push(def.key);
      continue;
    }
    const fixed = repairField(lines, conf, layout, def);
    if (fixed) {
      lines = fixed;
      repaired.push(def.key);
    }
  }
  return parseLines(lines, layout, repaired, now);
}

// How many of this line's own check digits pass, used to choose between ways
// of lining a line up when OCR has dropped or invented a character.
function localScore(layout: Layout, lineIdx: number, text: string): number {
  const probe: string[] = [];
  probe[lineIdx] = applyClasses(text, layout.classes[lineIdx]);
  return layout.fields.filter((f) => f.line === lineIdx && fieldPasses(probe, f)).length;
}

// Ways to bring a line to its exact length. Usually one: resize the longest
// filler run. When the line is exactly one character off and carries check
// digits of its own, also every single deletion (an invented character) or
// single "<" insertion (a dropped one). Which of them is right is left to the
// check digits: a wrong alignment passes all of a line's checks about one time
// in a hundred, the right one passes all of them.
function alignments(line: MrzLine, layout: Layout, lineIdx: number): MrzLine[] {
  const out: MrzLine[] = [];
  const base = fitLength(line, layout.len);
  if (base) out.push(base);
  const diff = line.text.length - layout.len;
  const hasChecks = layout.fields.some((f) => f.line === lineIdx);
  if (hasChecks && Math.abs(diff) === 1) {
    const seen = new Set(out.map((o) => o.text));
    for (let p = 0; p <= line.text.length; p++) {
      let text: string;
      let conf: number[];
      if (diff === 1) {
        if (p === line.text.length) continue;
        text = line.text.slice(0, p) + line.text.slice(p + 1);
        conf = [...line.conf.slice(0, p), ...line.conf.slice(p + 1)];
      } else {
        text = line.text.slice(0, p) + "<" + line.text.slice(p);
        conf = [...line.conf.slice(0, p), 100, ...line.conf.slice(p)];
      }
      if (seen.has(text)) continue;
      seen.add(text);
      out.push({ text, conf });
    }
  }
  return out;
}

function bestAlignment(line: MrzLine, layout: Layout, lineIdx: number): MrzLine | null {
  const options = alignments(line, layout, lineIdx);
  if (options.length === 0) return null;
  let best = options[0];
  let bestScore = localScore(layout, lineIdx, best.text);
  for (let i = 1; i < options.length; i++) {
    const s = localScore(layout, lineIdx, options[i].text);
    if (s > bestScore) {
      best = options[i];
      bestScore = s;
    }
  }
  return best;
}

/**
 * Find the MRZ in a set of OCR lines and return the best parse, or null when
 * nothing that looks like one passes at least two of its check digits.
 */
export function findMrz(rawLines: MrzLine[], now: Date = new Date()): ParsedMrz | null {
  const lines = rawLines.map(normalizeLine).filter(isMrzLike).map(fixFillerNoise);
  let best: ParsedMrz | null = null;
  for (let i = 0; i < lines.length; i++) {
    for (const layout of LAYOUTS) {
      if (i + layout.lineCount > lines.length) continue;
      const fitted: MrzLine[] = [];
      for (let k = 0; k < layout.lineCount; k++) {
        const f = bestAlignment(lines[i + k], layout, k);
        if (!f) break;
        fitted.push(f);
      }
      if (fitted.length !== layout.lineCount) continue;
      const parsed = parseGroup(fitted, layout, now);
      if (!best || parsed.score > best.score || (parsed.score === best.score && parsed.repaired.length < best.repaired.length)) {
        best = parsed;
      }
    }
  }
  return best && best.score >= 2 ? best : null;
}

/**
 * The text with every line that looks like part of an MRZ removed. The labelled
 * fields on the face of the document are read from this: MRZ lines are long
 * runs of capitals and digits that the face-field patterns (a document number
 * is "a letter and some digits") would otherwise match garbage in.
 */
export function stripMrzLines(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((t) => {
      const raw = t.replace(/\s/g, "");
      if (!raw) return true;
      const norm = fixFillerNoise(normalizeLine({ text: t, conf: Array(t.length).fill(100) as number[] }));
      // MRZ-shaped, and almost every character of the original survived
      // normalising -- a line of ordinary Cyrillic text does not.
      return !(isMrzLike(norm) && norm.text.length / raw.length >= 0.8);
    })
    .join("\n");
}

/** Convenience for plain text (no per-character confidence). */
export function findMrzInText(text: string, now: Date = new Date()): ParsedMrz | null {
  return findMrz(
    text.split(/\r?\n/).map((t) => ({ text: t, conf: Array(t.length).fill(100) as number[] })),
    now,
  );
}
