"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { Modal } from "@/components/Modal";
import type { ExtractedFields } from "@/lib/passportOcr";
import { scanDocument, type ScanResult } from "@/lib/idScan/scan";
import type { Confidence, FieldKey } from "@/lib/idScan/merge";

type Side = "front" | "back";
type SideState = { file: File; url: string } | null;

// What the person reviews, top to bottom. Order follows the client form.
const REVIEW_FIELDS: FieldKey[] = ["name", "passport", "birth_date", "passport_issued_by", "address"];

// Scans a photographed ID (front, and optionally the back) and hands back a
// best-guess at the client fields it might fill. Runs entirely in the
// browser (tesseract.js, loaded on demand so it never costs anyone who
// never clicks this a single byte) -- the photo itself is never uploaded
// anywhere. See lib/idScan/scan.ts for the pipeline: the photo is cleaned
// up first, the machine readable zone (MRZ) is read when there is one and
// checked against its own check digits, and the labelled text on the face
// of the card is read as before (lib/passportOcr.ts).
//
// The result is a review form, not a fill-and-forget: every field is
// editable and carries a note saying how far it can be trusted (verified by
// a check digit, agreeing with the MRZ, a single unchecked reading, or in
// conflict with the MRZ). Nothing reaches the client form until the person
// presses the apply button, and what they have corrected is what is applied.
// The recognised TEXT stays available underneath, because OCR on a
// security-patterned card is never going to be perfect.
//
// Two ways to get a photo in per side: pick an existing file, or shoot one
// live via getUserMedia -- the desk scenario is a PC or tablet with a
// webcam and no "camera app" to hand off to the way a phone's file picker
// does. facingMode is requested as a preference ({ ideal }), not a hard
// constraint, so a laptop with only a front camera still gets a stream
// instead of an OverconstrainedError.
export function PassportScanner({
  onExtract,
}: {
  onExtract: (fields: ExtractedFields) => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<Side>("front");
  const [images, setImages] = useState<Record<Side, SideState>>({ front: null, back: null });
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ScanResult | null>(null);
  // What the review form holds: starts as the scan's fields, then whatever the
  // person types. `touched` marks the fields they changed -- a note about how
  // sure the scanner was no longer describes a value the person rewrote.
  const [values, setValues] = useState<ExtractedFields>({});
  const [touched, setTouched] = useState<Set<FieldKey>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOn(false);
  };

  // Stop the camera the moment this unmounts, however that happens -- a
  // left-open stream is a lit camera light and a dangling permission grant.
  useEffect(() => () => stopCamera(), []);

  const clearResult = () => {
    setResult(null);
    setValues({});
    setTouched(new Set());
    setError(null);
  };

  const reset = () => {
    setImages({ front: null, back: null });
    setSide("front");
    clearResult();
    setProgress(0);
  };

  const startCamera = async () => {
    setCameraError(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOn(true);
      // The <video> only mounts once cameraOn flips, so the stream is
      // attached a tick later, once the ref actually exists.
      requestAnimationFrame(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      });
    } catch {
      setCameraError(true);
    }
  };

  const setSideImage = (file: File) => {
    setImages((prev) => ({ ...prev, [side]: { file, url: URL.createObjectURL(file) } }));
    clearResult();
  };

  // A manual fallback next to recognize()'s own rotateAuto: OSD detection
  // is good at "which way is up" but a photo taken at an angle across a
  // desk isn't always a clean multiple of 90 degrees, and there's no
  // reason to make someone re-take a photo that's simply sideways when
  // turning it is one tap.
  const rotateCurrent = async () => {
    const file = images[side]?.file;
    if (!file) return;
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.height;
    canvas.height = bitmap.width;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    canvas.toBlob((blob) => {
      if (blob) setSideImage(new File([blob], file.name, { type: "image/jpeg" }));
    }, "image/jpeg", 0.92);
  };

  const capturePhoto = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => {
      if (blob) setSideImage(new File([blob], `id-scan-${side}.jpg`, { type: "image/jpeg" }));
      stopCamera();
    }, "image/jpeg", 0.92);
  };

  const runOcr = async () => {
    const sides = (["front", "back"] as Side[])
      .filter((s) => images[s])
      .map((s) => ({ side: s, file: images[s]!.file }));
    if (sides.length === 0) return;
    setRunning(true);
    setProgress(0);
    clearResult();
    try {
      const scan = await scanDocument(sides, { onProgress: setProgress });
      setResult(scan);
      setValues(scan.fields);
    } catch (err) {
      setError(err instanceof Error ? err.message : "error");
    }
    setRunning(false);
    setProgress(100);
  };

  const editField = (key: FieldKey, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setTouched((prev) => new Set(prev).add(key));
  };

  const apply = () => {
    // Blank fields are dropped here as well as in the forms: a field the scan
    // (and the person) left empty must never blank out something already typed.
    const filled: ExtractedFields = {};
    for (const key of REVIEW_FIELDS) {
      const v = values[key]?.trim();
      if (v) filled[key] = v;
    }
    onExtract(filled);
    setOpen(false);
    stopCamera();
    reset();
  };

  const guessCount = REVIEW_FIELDS.filter((key) => values[key]?.trim()).length;
  const current = images[side];

  const fieldLabels: Record<FieldKey, string> = {
    name: t.clients.form.name,
    passport: t.clients.form.passport,
    birth_date: t.clients.form.birthDate,
    passport_issued_by: t.clients.form.passportIssuedBy,
    address: t.clients.form.address,
  };
  // How far each kind of reading can be trusted -- the wording is the point:
  // green says a check digit (or a second reading) agrees, amber says look,
  // red says the two readings of the same document disagree.
  const confidenceView: Record<Confidence, { text: string; tone: "ok" | "look" | "bad" }> = {
    check: { text: t.clients.form.scanConfCheck, tone: "ok" },
    match: { text: t.clients.form.scanConfMatch, tone: "ok" },
    fixed: { text: t.clients.form.scanConfFixed, tone: "look" },
    single: { text: t.clients.form.scanConfSingle, tone: "look" },
    conflict: { text: t.clients.form.scanConfConflict, tone: "bad" },
  };
  const toneClass = {
    ok: "bg-[var(--wash-emerald)] text-[var(--wash-emerald-ink)] border-[var(--wash-emerald-border)]",
    look: "bg-[var(--wash-amber)] text-[var(--wash-amber-ink)] border-[var(--wash-amber-border)]",
    bad: "bg-[var(--wash-rose)] text-[var(--wash-rose-ink)] border-[var(--wash-rose-border)]",
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn btn-secondary btn-xs flex w-fit items-center gap-1.5"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4">
          <path d="M4 8V6a2 2 0 0 1 2-2h2M4 16v2a2 2 0 0 0 2 2h2M20 8V6a2 2 0 0 0-2-2h-2M20 16v2a2 2 0 0 1-2 2h-2" />
          <circle cx="12" cy="12" r="3.2" />
        </svg>
        {t.clients.form.scanButton}
      </button>

      {open && (
        <Modal
          title={t.clients.form.scanTitle}
          onClose={() => {
            setOpen(false);
            stopCamera();
            reset();
          }}
        >
          <div className="flex flex-col gap-3">
            <p className="text-xs text-[var(--ink-4)]">{t.clients.form.scanHint}</p>

            {/* Front/back tabs -- each remembers its own photo, so
                switching over to shoot the back never loses the front. */}
            <div className="flex gap-1 rounded-lg border border-[var(--field-border)] p-1">
              {(["front", "back"] as Side[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    stopCamera();
                    setSide(s);
                  }}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                    side === s
                      ? "bg-brand text-white"
                      : "text-[var(--ink-3)] hover:bg-[var(--hover-c)]"
                  }`}
                >
                  {images[s] && (
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${side === s ? "bg-white" : "bg-[var(--wash-emerald-ink)]"}`}
                    />
                  )}
                  {s === "front" ? t.clients.form.scanSideFront : t.clients.form.scanSideBack}
                </button>
              ))}
            </div>

            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) setSideImage(file);
              }}
            />

            {cameraOn ? (
              <div className="flex flex-col gap-2">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="max-h-64 w-full rounded-lg border border-[var(--border-c)] bg-black object-contain"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={capturePhoto}
                    className="btn btn-primary btn-xs flex-1"
                  >
                    {t.clients.form.scanCapture}
                  </button>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="btn btn-secondary btn-xs"
                  >
                    {t.clients.form.scanClose}
                  </button>
                </div>
              </div>
            ) : current ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={current.url}
                alt=""
                className="max-h-64 w-full rounded-lg border border-[var(--border-c)] object-contain"
              />
            ) : (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="flex h-24 flex-1 flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-[var(--field-border)] text-xs text-[var(--ink-4)] transition-colors hover:border-[var(--field-focus-border)] hover:text-[var(--ink-2)]"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-5 w-5">
                    <rect x="3" y="5" width="18" height="15" rx="2" />
                    <path d="m3 16 5-5 4 4 3-3 6 6" />
                    <circle cx="8" cy="9" r="1.5" />
                  </svg>
                  {t.clients.form.scanPick}
                </button>
                <button
                  type="button"
                  onClick={startCamera}
                  className="flex h-24 flex-1 flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-[var(--field-border)] text-xs text-[var(--ink-4)] transition-colors hover:border-[var(--field-focus-border)] hover:text-[var(--ink-2)]"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-5 w-5">
                    <path d="M4 8a2 2 0 0 1 2-2h1.5l1-1.5h7l1 1.5H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
                    <circle cx="12" cy="13" r="3.2" />
                  </svg>
                  {t.clients.form.scanCamera}
                </button>
              </div>
            )}

            {cameraError && (
              <p className="text-xs text-[var(--wash-rose-ink)]">{t.clients.form.scanCameraError}</p>
            )}

            {current && !cameraOn && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="btn btn-secondary btn-xs w-fit"
                >
                  {t.clients.form.scanRetake}
                </button>
                <button
                  type="button"
                  onClick={rotateCurrent}
                  className="btn btn-secondary btn-xs flex w-fit items-center gap-1.5"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5">
                    <path d="M4 12a8 8 0 1 1 2.34 5.66" />
                    <path d="M4 17v-5h5" />
                  </svg>
                  {t.clients.form.scanRotate}
                </button>
              </div>
            )}

            {(images.front || images.back) && !cameraOn && (
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={runOcr}
                  disabled={running}
                  className="btn btn-primary btn-xs w-fit"
                >
                  {running ? `${t.clients.form.scanRunning} ${progress}%` : t.clients.form.scanRecognize}
                </button>
                {/* One button, one recognize() call -- whichever sides have a
                    photo right now get read together in that single pass and
                    their text is combined before fields are guessed, not
                    scanned as two separate guesses. Spelling that out here
                    since it isn't obvious from the tabs alone. */}
                {!running && (
                  <p className="text-[11px] text-[var(--ink-4)]">
                    {images.front && images.back
                      ? t.clients.form.scanRecognizeBothSides
                      : t.clients.form.scanRecognizeOneSide.replace(
                          "{side}",
                          images.back ? t.clients.form.scanSideBack : t.clients.form.scanSideFront,
                        )}
                  </p>
                )}
              </div>
            )}

            {error && (
              <p className="rounded-lg border border-[var(--wash-rose-border)] bg-[var(--wash-rose)] px-3 py-2 text-xs text-[var(--wash-rose-ink)]">
                {error}
              </p>
            )}

            {result && (
              <div className="flex flex-col gap-3">
                {/* The MRZ is the one part of the document that checks itself;
                    saying plainly whether it was found tells the person how
                    much of the form below is verified and how much is a read
                    of printed text that still needs their eyes. */}
                <p
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    result.mrz && result.mrz.score >= 3 ? toneClass.ok : toneClass.look
                  }`}
                >
                  {!result.mrz
                    ? t.clients.form.scanMrzMissing
                    : result.mrz.score >= 3
                      ? t.clients.form.scanMrzFound
                      : t.clients.form.scanMrzPartial}
                </p>
                {result.warnings.map((w) =>
                  w.kind === "expired" ? (
                    <p key="expired" className={`rounded-lg border px-3 py-2 text-xs ${toneClass.bad}`}>
                      {t.clients.form.scanExpired.replace("{date}", w.date)}
                    </p>
                  ) : null,
                )}

                <p className="text-xs font-medium text-[var(--ink-3)]">{t.clients.form.scanReviewTitle}</p>
                <div className="flex flex-col gap-2.5">
                  {REVIEW_FIELDS.map((key) => {
                    const kind = result.confidence[key];
                    const view = kind && !touched.has(key) ? confidenceView[kind] : null;
                    return (
                      <label key={key} className="flex flex-col gap-1 text-xs">
                        <span className="font-medium text-[var(--ink-2)]">{fieldLabels[key]}</span>
                        <input
                          type={key === "birth_date" ? "date" : "text"}
                          value={values[key] ?? ""}
                          onChange={(e) => editField(key, e.target.value)}
                          className="h-9 rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors focus:border-[var(--field-focus-border)] focus:outline-none focus:ring-2 focus:ring-[var(--field-focus-ring)]"
                        />
                        {view && (
                          <span className={`w-fit rounded-md border px-2 py-0.5 text-[11px] ${toneClass[view.tone]}`}>
                            {view.text}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>

                <details className="text-xs">
                  <summary className="cursor-pointer font-medium text-[var(--ink-3)]">
                    {t.clients.form.scanRawLabel}
                  </summary>
                  <div className="mt-2 flex flex-col gap-2">
                    {result.mrz && (
                      <div className="flex flex-col gap-1">
                        <p className="text-[11px] font-medium text-[var(--ink-3)]">{t.clients.form.scanMrzLines}</p>
                        <pre className="overflow-x-auto rounded-lg border border-[var(--border-c)] bg-[var(--surface-2)] p-2.5 font-mono text-[11px] text-[var(--ink-2)]">
                          {result.mrz.lines.join("\n")}
                        </pre>
                      </div>
                    )}
                    <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--border-c)] bg-[var(--surface-2)] p-2.5 font-mono text-[11px] text-[var(--ink-2)]">
                      {result.rawText.trim() || t.clients.form.scanEmpty}
                    </pre>
                  </div>
                </details>

                {guessCount > 0 && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--wash-emerald-border)] bg-[var(--wash-emerald)] px-3 py-2.5">
                    <p className="text-xs text-[var(--wash-emerald-ink)]">
                      {guessCount} {t.clients.form.scanFieldsFound}
                    </p>
                    <button
                      type="button"
                      onClick={apply}
                      className="btn btn-primary btn-xs shrink-0"
                    >
                      {t.clients.form.scanApply}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
