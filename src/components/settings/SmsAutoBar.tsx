"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";

// SMS to clients without anyone pressing anything: the daily payment
// reminders (sms_enabled) and «thank you for the payment» (sms_paid_enabled)
// in one switch. The background jobs send them (lib/jobs/tick.ts).
export function SmsAutoBar({
  onMessage,
  onChanged,
}: {
  onMessage: (text: string, ok: boolean) => void;
  onChanged: () => void;
}) {
  const { t } = useLocale();
  const s = t.settings.sms;
  const [state, setState] = useState<{ reminders: boolean; paid: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void createClient()
      .schema("crm")
      .from("settings")
      .select("sms_enabled, sms_paid_enabled")
      .maybeSingle()
      .then(({ data }) => {
        if (alive && data) setState({ reminders: !!data.sms_enabled, paid: !!data.sms_paid_enabled });
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!state) return null;
  const on = state.reminders && state.paid;

  const enable = async () => {
    setBusy(true);
    const { error } = await createClient()
      .schema("crm")
      .from("settings")
      .update({ sms_enabled: true, sms_paid_enabled: true })
      .eq("id", true);
    setBusy(false);
    if (error) return onMessage(error.message, false);
    setState({ reminders: true, paid: true });
    onMessage(s.autoEnabled, true);
    onChanged();
  };

  return (
    <div
      className={`flex flex-wrap items-center gap-3 rounded-2xl border px-5 py-4 text-sm ${
        on
          ? "border-[var(--wash-emerald-border,var(--border-c))] bg-[var(--wash-emerald)] text-[var(--wash-emerald-ink)]"
          : "border-[var(--wash-amber-border)] bg-[var(--wash-amber)] text-[var(--wash-amber-ink)]"
      }`}
    >
      <p className="min-w-0 flex-1">{on ? s.autoOn : s.autoOff}</p>
      {!on && (
        <button type="button" disabled={busy} onClick={() => void enable()} className="btn btn-primary btn-sm">
          {s.autoEnable}
        </button>
      )}
    </div>
  );
}
