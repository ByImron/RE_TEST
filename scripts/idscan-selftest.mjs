// Self-test for the ID scanner's pure logic (MRZ parsing / check digits /
// merging). Runs under plain node 22.18+ (it imports the TypeScript sources
// directly):
//
//   node scripts/idscan-selftest.mjs
//
// Every document in here is invented. No real person's data is used, and the
// OCR engine itself is not exercised -- only what happens to its text.

import assert from "node:assert/strict";

const mrz = await import("../src/lib/idScan/mrz.ts");
const merge = await import("../src/lib/idScan/merge.ts");
const { checkDigit, findMrz, findMrzInText, stripMrzLines } = mrz;

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}\n     ${err.message}`);
    process.exitCode = 1;
  }
}

const NOW = new Date("2026-12-01T00:00:00Z");
const lines = (...ls) => ls.map((t) => ({ text: t, conf: Array(t.length).fill(100) }));
const pad = (s, n) => s.padEnd(n, "<");

// Builds a valid TD1 from invented data, with every check digit computed.
function buildTd1({ doc, dob, sex, exp, nat = "TJK", issuer = "TJK", name, optional1 = "", optional2 = "" }) {
  let l1;
  if (doc.length > 9) {
    // Overflow rule: slot is "<", the rest of the number plus its digit opens the optional data.
    const ext = doc.slice(9) + checkDigit(doc);
    l1 = pad("I<" + issuer + doc.slice(0, 9) + "<" + ext + optional1, 30);
  } else {
    l1 = pad("I<" + issuer + doc.padEnd(9, "<") + checkDigit(doc.padEnd(9, "<")) + optional1, 30);
  }
  const l2base = dob + checkDigit(dob) + sex + exp + checkDigit(exp) + nat + pad(optional2, 11);
  const composite = checkDigit(l1.slice(5, 30) + l2base.slice(0, 7) + l2base.slice(8, 15) + l2base.slice(18, 29));
  const l2 = l2base + composite;
  const l3 = pad(name, 30);
  return [l1, l2, l3];
}

const SAMPLE = buildTd1({ doc: "A00000012", dob: "900101", sex: "M", exp: "310101", name: "TESTOV<<TEST<TESTOVICH" });

test("check digit matches the ICAO worked example (L898902C3 -> 6)", () => {
  assert.equal(checkDigit("L898902C3"), 6);
});

test("ICAO TD1 specimen parses and every check digit passes", () => {
  const p = findMrz(
    lines("I<UTOD231458907<<<<<<<<<<<<<<<", "7408122F1204159UTO<<<<<<<<<<<6", "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"),
    NOW,
  );
  assert.ok(p);
  assert.equal(p.format, "TD1");
  assert.equal(p.documentNumber, "D23145890");
  assert.equal(p.surname, "ERIKSSON");
  assert.equal(p.givenNames, "ANNA MARIA");
  assert.equal(p.birthDate, "1974-08-12");
  assert.equal(p.expiryDate, "2012-04-15");
  assert.deepEqual([p.checks.documentNumber, p.checks.birthDate, p.checks.expiryDate, p.checks.composite], [true, true, true, true]);
  assert.equal(p.score, 4);
});

test("ICAO TD3 specimen parses (personal number check digit included)", () => {
  const p = findMrz(
    lines("P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C36UTO7408122F1204159ZE184226B<<<<<10"),
    NOW,
  );
  assert.ok(p, "TD3 not found");
  assert.equal(p.format, "TD3");
  assert.equal(p.documentNumber, "L898902C3");
  assert.equal(p.checks.personalNumber, true);
  assert.equal(p.score, 4);
});

test("an invented TJK TD1 round-trips", () => {
  const p = findMrz(lines(...SAMPLE), NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A00000012");
  assert.equal(p.birthDate, "1990-01-01");
  assert.equal(p.expiryDate, "2031-01-01");
  assert.equal(p.sex, "M");
  assert.equal(p.issuingState, "TJK");
  assert.equal(p.score, 4);
  assert.deepEqual(p.repaired, []);
});

test("document number longer than nine characters (overflow rule)", () => {
  const p = findMrz(lines(...buildTd1({ doc: "A12345678901", dob: "850505", sex: "F", exp: "300505", name: "TESTOVA<<TESTA" })), NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A12345678901");
  assert.equal(p.checks.documentNumber, true);
});

test("letters read in numeric fields are folded back to digits (O -> 0, I -> 1)", () => {
  const noisy = [SAMPLE[0], SAMPLE[1].replace("900101", "9OO1O1"), SAMPLE[2]];
  const p = findMrz(lines(...noisy), NOW);
  assert.ok(p);
  assert.equal(p.birthDate, "1990-01-01");
  assert.equal(p.checks.birthDate, true);
});

test("a miscounted filler run is repaired by length fitting", () => {
  const noisy = [SAMPLE[0].replace("<<<<<<<<<<<<<<<", "<<<<<<<<<<<<<"), SAMPLE[1], SAMPLE[2].replace(/<{8}$/, "<<<<<<<<<<")];
  const p = findMrz(lines(...noisy), NOW);
  assert.ok(p);
  assert.equal(p.score, 4);
});

test("an invented character in the middle of a line is found by the check digits", () => {
  const noisy = [SAMPLE[0].replace("TJK", "TJIK"), SAMPLE[1], SAMPLE[2]]; // 31 characters
  const p = findMrz(lines(...noisy), NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A00000012");
  assert.equal(p.score, 4);
});

test("a dropped character in the middle of a line is found by the check digits", () => {
  const noisy = [SAMPLE[0].replace("TJK", "TJ"), SAMPLE[1], SAMPLE[2]]; // 29 characters
  const p = findMrz(lines(...noisy), NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A00000012");
  assert.equal(p.score, 4);
});

test("fillers misread as K/C/L are restored", () => {
  const noisy = [SAMPLE[0].replace(/<{15}$/, "KKKKKKKKKKKKKKK"), SAMPLE[1].replace(/<{11}/, "CCCCCCCCCCC"), SAMPLE[2].replace(/<{8}$/, "LLLLLLLL")];
  const p = findMrz(lines(...noisy), NOW);
  assert.ok(p);
  assert.equal(p.score, 4);
  assert.equal(p.surname, "TESTOV");
});

test("a low-confidence character is repaired through its check digit", () => {
  // A "0" in the document number was read as "8", with low confidence there.
  const l1 = SAMPLE[0].replace("A00000012", "A00800012");
  const conf = [Array(30).fill(100), Array(30).fill(100), Array(30).fill(100)];
  conf[0][8] = 40;
  const p = findMrz([{ text: l1, conf: conf[0] }, { text: SAMPLE[1], conf: conf[1] }, { text: SAMPLE[2], conf: conf[2] }], NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A00000012");
  assert.deepEqual(p.repaired, ["documentNumber"]);
});

test("zeros read as the letter O in a document number are corrected when both digits agree", () => {
  const p = findMrz(lines(SAMPLE[0].replace("A00000012", "AOOOOOO12"), SAMPLE[1], SAMPLE[2]), NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A00000012");
  assert.deepEqual(p.repaired, ["documentNumber"]);
  assert.equal(p.score, 4);
});

test("a document number that genuinely holds the letter O is left alone", () => {
  const p = findMrz(lines(...buildTd1({ doc: "AO1234567", dob: "900101", sex: "M", exp: "310101", name: "TESTOV<<TEST" })), NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "AO1234567");
  assert.deepEqual(p.repaired, []);
});

test("without per-character confidence nothing is guessed", () => {
  const l1 = SAMPLE[0].replace("A00000012", "A00800012");
  const p = findMrz(lines(l1, SAMPLE[1], SAMPLE[2]), NOW);
  // composite and document number fail, birth and expiry still pass -> found, but unrepaired and unchecked
  assert.ok(p);
  assert.equal(p.checks.documentNumber, false);
  assert.deepEqual(p.repaired, []);
});

test("ordinary text is not mistaken for an MRZ", () => {
  assert.equal(findMrzInText("Республика Таджикистан\nRepublic of Tajikistan\nSurname / BERDIEVA\n02.02.1999"), null);
  assert.equal(findMrzInText(""), null);
});

test("MRZ is found among surrounding card text", () => {
  const text = ["Суроға / Address", "ВИЛОЯТИ ХАТЛОН", "", ...SAMPLE].join("\n");
  const p = findMrzInText(text, NOW);
  assert.ok(p);
  assert.equal(p.documentNumber, "A00000012");
});

test("a future two-digit year for a birth date means the last century", () => {
  const p = findMrz(lines(...buildTd1({ doc: "B00000019", dob: "450303", sex: "M", exp: "300303", name: "TESTOV<<ELDER" })), NOW);
  assert.ok(p);
  assert.equal(p.birthDate, "1945-03-03");
});

test("MRZ lines are removed from the text the face fields are read from", () => {
  const face = ["Насаб/Surname", "ТЕСТОВ", "Санаи таваллуд/Date of birth", "01.01.1990"];
  const noisyMrz = ["I<TJKAO000000125<K<K<<<<<<<<<<", "9001011M3101012T7<<<<<<<<<<<<<", "TESTOXTEST<TESTOICH<<<<<<<<<XX"];
  const out = stripMrzLines([...face, ...noisyMrz].join("\n")).split("\n");
  assert.deepEqual(out, face);
});

// ---- merge

const face = { name: "ТЕСТОВ ТЕСТ ТЕСТОВИЧ", passport: "A00000012", birth_date: "1990-01-01", address: "ВИЛОЯТИ ХАТЛОН" };

test("merge: verified MRZ values win and carry 'check'", () => {
  const p = findMrz(lines(...SAMPLE), NOW);
  const m = merge.mergeScan({ ...face, passport: "A0O00012", birth_date: "1990-01-07" }, p, NOW);
  assert.equal(m.fields.passport, "A00000012");
  assert.equal(m.confidence.passport, "check");
  assert.equal(m.fields.birth_date, "1990-01-01");
  assert.equal(m.confidence.birth_date, "check");
  assert.equal(m.confidence.address, "single");
});

test("merge: a Cyrillic name that agrees with the MRZ is 'match'", () => {
  const p = findMrz(lines(...SAMPLE), NOW);
  const m = merge.mergeScan(face, p, NOW);
  assert.equal(m.confidence.name, "match");
  assert.equal(m.fields.name, face.name);
});

test("merge: a Cyrillic name that disagrees is 'conflict' and is kept", () => {
  const p = findMrz(lines(...SAMPLE), NOW);
  const m = merge.mergeScan({ ...face, name: "РАХИМОВ КАРИМ САИДОВИЧ" }, p, NOW);
  assert.equal(m.confidence.name, "conflict");
  assert.equal(m.fields.name, "РАХИМОВ КАРИМ САИДОВИЧ");
});

test("merge: a badly read MRZ (score under 3) does not raise a name conflict", () => {
  const garbled = SAMPLE[0].replace("A00000012", "A00800012"); // document number and composite fail, dates pass
  const p = findMrz(lines(garbled, SAMPLE[1], SAMPLE[2].replace("TESTOV", "TESTOX")), NOW);
  assert.ok(p);
  assert.ok(p.score < 3, `score was ${p.score}`);
  const m = merge.mergeScan({ ...face, name: "РАХИМОВ КАРИМ САИДОВИЧ" }, p, NOW);
  assert.equal(m.confidence.name, "single");
});

test("merge: real Tajik name pairs score as a match", () => {
  // Spelling pairs taken from the card layout notes, split between the Cyrillic and Latin lines.
  assert.ok(merge.nameSimilarity("ДИЛАФРӮЗ", "DILAFRUZ") >= 0.9);
  assert.ok(merge.nameSimilarity("ИБОДУЛЛОЕВ ҲУСЕЙН", "IBODULLOEV HUSEYN") >= 0.7);
});

test("merge: no MRZ keeps the face reading and says so", () => {
  const m = merge.mergeScan(face, null, NOW);
  assert.deepEqual(m.warnings, [{ kind: "mrzMissing" }]);
  assert.equal(m.confidence.passport, "single");
});

test("merge: an expired document is flagged only when its expiry digit verifies", () => {
  const p = findMrz(lines(...buildTd1({ doc: "C00000010", dob: "800808", sex: "F", exp: "200808", name: "TESTOVA<<OLD" })), NOW);
  const m = merge.mergeScan({}, p, NOW);
  assert.deepEqual(m.warnings, [{ kind: "expired", date: "2020-08-08" }]);
});

console.log(`\n${passed} passed${process.exitCode ? ", with failures" : ""}`);
