"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useSettings } from "@/lib/settings/SettingsProvider";

type Enrolled = { factorId: string; qr: string; secret: string };

// Connecting an authenticator app (Supabase MFA, TOTP): QR code + manual key,
// then the first 6-digit code from the app confirms it. Used by the sign-in
// gate (forced) and by the Security page (by choice).
export function TotpEnroll({
  onDone,
  fieldClass,
  labelClass,
  buttonClass = "btn btn-yellow btn-lg",
}: {
  onDone: () => void;
  fieldClass: string;
  labelClass: string;
  buttonClass?: string;
}) {
  const { t } = useLocale();
  const s = t.security;
  const { settings } = useSettings();
  const [enrolled, setEnrolled] = useState<Enrolled | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    // StrictMode runs effects twice in development: one enrolment is enough.
    if (started.current) return;
    started.current = true;
    void (async () => {
      const supabase = createClient();
      // An earlier attempt that was never confirmed leaves an unverified
      // factor behind; clear it so the new QR code is the only one.
      const { data: list } = await supabase.auth.mfa.listFactors();
      for (const f of list?.all ?? []) {
        if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      // The name the app shows next to the codes: this company (white-label),
      // or the site's address when the company name is not readable yet.
      const issuer = (settings.company_name || window.location.hostname || "CRM").slice(0, 60);
      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        issuer,
        friendlyName: `${issuer} ${new Date().toISOString().slice(0, 16)}`,
      });
      if (enrollError || !data) {
        setError(s.enrollFailed.replace("{error}", enrollError?.message ?? "—"));
        return;
      }
      setEnrolled({ factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    })();
  }, [settings.company_name, s.enrollFailed]);

  const confirm = async () => {
    if (!enrolled) return;
    setBusy(true);
    setError(null);
    const { error: verifyError } = await createClient().auth.mfa.challengeAndVerify({
      factorId: enrolled.factorId,
      code: code.replace(/\s/g, ""),
    });
    setBusy(false);
    if (verifyError) {
      setError(s.wrongCode);
      setCode("");
      return;
    }
    onDone();
  };

  if (!enrolled) {
    return error ? (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    ) : (
      <p className="text-sm text-[var(--ink-4)]">{s.preparing}</p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm leading-relaxed">
        <li>{s.step1}</li>
        <li>
          {s.step2}
          <div className="mt-2 flex flex-wrap items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enrolled.qr} alt="QR" width={176} height={176} className="rounded-lg border border-slate-200 bg-white p-2" />
            <div className="min-w-0 flex-1 text-xs">
              <p className="opacity-80">{s.manualKey}</p>
              <code className="mt-1 block break-all rounded bg-black/5 px-2 py-1.5 font-mono text-[13px] tracking-wider">
                {enrolled.secret}
              </code>
            </div>
          </div>
        </li>
        <li>{s.step3}</li>
      </ol>
      <label className="flex flex-col gap-1.5">
        <span className={labelClass}>{s.code}</span>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={8}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/[^\d\s]/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void confirm();
            }
          }}
          className={`${fieldClass} tracking-[0.4em]`}
          placeholder="123456"
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={() => void confirm()}
        disabled={busy || code.replace(/\s/g, "").length < 6}
        className={buttonClass}
      >
        {busy ? s.verifying : s.enable}
      </button>
    </div>
  );
}
