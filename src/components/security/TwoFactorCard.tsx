"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { TotpEnroll } from "@/components/security/TotpEnroll";

const FIELD =
  "h-10 w-full max-w-xs rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)]";
const LABEL = "text-[13px] font-semibold text-[var(--ink-2)]";

// The person's own two-factor sign-in: on / off. Off is not offered when the
// role requires it (Settings -> Доступ): the next sign-in would ask anyway.
export function TwoFactorCard({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t } = useLocale();
  const s = t.security;
  const confirm = useConfirm();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [required, setRequired] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [busy, setBusy] = useState(false);

  // Re-read after turning on/off: version + 1.
  const [version, setVersion] = useState(0);
  const load = () => setVersion((v) => v + 1);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const supabase = createClient();
      const [factors, status] = await Promise.all([
        supabase.auth.mfa.listFactors(),
        supabase.schema("crm").rpc("my_mfa_status"),
      ]);
      if (!alive) return;
      setFactorId(factors.data?.totp?.find((f) => f.status === "verified")?.id ?? null);
      setRequired(!status.error && !!(status.data as { required?: boolean } | null)?.required);
      setLoaded(true);
    })();
    return () => {
      alive = false;
    };
  }, [version]);

  const turnOff = async () => {
    if (!factorId || !(await confirm(s.confirmOff))) return;
    setBusy(true);
    const { error } = await createClient().auth.mfa.unenroll({ factorId });
    setBusy(false);
    if (error) {
      onMessage(error.message, false);
      return;
    }
    onMessage(s.turnedOff, true);
    load();
  };

  if (!loaded) return <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
            factorId ? "bg-[var(--wash-emerald)] text-[var(--wash-emerald-ink)]" : "bg-[var(--wash-amber)] text-[var(--wash-amber-ink)]"
          }`}
        >
          {factorId ? s.on : s.off}
        </span>
        {factorId && !required && (
          <button type="button" onClick={() => void turnOff()} disabled={busy} className="btn btn-light btn-sm">
            {s.turnOff}
          </button>
        )}
        {!factorId && !enrolling && (
          <button type="button" onClick={() => setEnrolling(true)} className="btn btn-primary btn-sm">
            {s.turnOn}
          </button>
        )}
        {enrolling && (
          <button type="button" onClick={() => setEnrolling(false)} className="btn btn-light btn-sm">
            {s.cancel}
          </button>
        )}
      </div>
      {factorId && required && <p className="text-xs text-[var(--ink-4)]">{s.requiredNote}</p>}
      {enrolling && !factorId && (
        <div className="rounded-xl border border-[var(--border-c)] p-4 text-[var(--ink-2)]">
          <TotpEnroll
            fieldClass={FIELD}
            labelClass={LABEL}
            buttonClass="btn btn-primary btn-md self-start"
            onDone={() => {
              setEnrolling(false);
              onMessage(s.turnedOn, true);
              load();
            }}
          />
        </div>
      )}
    </div>
  );
}
