"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { CheckIcon } from "@/components/icons";
import { Field, SettingsCard } from "@/components/settings/SettingsParts";
import { PAID_SMS_PLACEHOLDERS, PAID_SMS_PRESETS, renderPaidSms, smsSegments } from "@/lib/sms/paidSmsText";

const FIELD_CLASS =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

type Stats = { pending: number; sent_today: number; failed_7d: number; next_at: string | null };

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

// «Спасибо, получили» -- SMS клиенту через N минут после оплаты (блок 087).
// Своя кнопка «Сохранить», как у остальных автоматических рассылок: включить
// и проверить можно, не трогая остальную форму.
export function PaidSmsCard({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t, locale } = useLocale();
  const p = t.settings.paidSms;
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [delay, setDelay] = useState("60");
  const [template, setTemplate] = useState("");
  const [company, setCompany] = useState("");
  const [saved, setSaved] = useState({ enabled: false, delay: "60", template: "" });
  const [stats, setStats] = useState<Stats | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    Promise.all([
      supabase
        .schema("crm")
        .from("settings")
        .select("sms_paid_enabled, sms_paid_delay_minutes, sms_paid_template, company_name")
        .maybeSingle(),
      supabase.schema("crm").rpc("notification_stats", { p_kind: "sms_paid" }),
    ]).then(([{ data }, { data: st }]) => {
      if (cancelled) return;
      if (data) {
        const next = {
          enabled: !!data.sms_paid_enabled,
          delay: String(data.sms_paid_delay_minutes ?? 60),
          template: (data.sms_paid_template as string | null) ?? "",
        };
        setEnabled(next.enabled);
        setDelay(next.delay);
        setTemplate(next.template);
        setSaved(next);
        setCompany((data.company_name as string | null) ?? "");
      }
      if (st) setStats(st as Stats);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Дата для образца -- сегодняшняя, один раз при открытии.
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const effective = template.trim() || (locale === "tj" ? PAID_SMS_PRESETS.tj : PAID_SMS_PRESETS.ru);
  const preview = useMemo(
    () =>
      renderPaidSms(effective, {
        clientName: locale === "tj" ? "Алӣ Валиев" : "Али Валиев",
        amount: 5000,
        currency: "TJS",
        contractNumber: "15",
        paidDate: today,
        paidTotal: 85000,
        remaining: 120000,
        object: locale === "tj" ? "Хонаи 24" : "Кв. 24",
        company,
      }),
    [effective, locale, company, today]
  );
  const seg = smsSegments(preview);
  const dirty = enabled !== saved.enabled || delay !== saved.delay || template !== saved.template;

  const save = async () => {
    const minutes = Math.min(1440, Math.max(0, Math.round(Number(delay) || 0)));
    setBusy(true);
    const { error } = await createClient()
      .schema("crm")
      .from("settings")
      .update({ sms_paid_enabled: enabled, sms_paid_delay_minutes: minutes, sms_paid_template: template.trim() || null })
      .eq("id", true);
    setBusy(false);
    if (error) {
      onMessage(error.message, false);
      return;
    }
    setDelay(String(minutes));
    setSaved({ enabled, delay: String(minutes), template });
    onMessage(p.saved, true);
  };

  if (!loaded) return null;

  return (
    <SettingsCard title={p.title} hint={p.hint} icon={<CheckIcon />}>
      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="h-4 w-4 accent-[var(--wash-emerald-ink)]"
        />
        <span className="text-sm font-semibold text-[var(--ink-2)]">{p.enabled}</span>
      </label>

      <Field label={p.delay} hint={p.delayHint} className="max-w-xs">
        <input
          type="number"
          min="0"
          max="1440"
          value={delay}
          onChange={(e) => setDelay(e.target.value)}
          className={FIELD_CLASS}
        />
      </Field>

      <div className="rounded-xl border border-[var(--border-c)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--wash-emerald)] text-[var(--wash-emerald-ink)]">
            <CheckIcon className="h-4 w-4" />
          </span>
          <span className="flex-1 text-sm font-semibold text-[var(--ink-2)]">{p.template}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTemplate(PAID_SMS_PRESETS.ru)}>
            {p.presetRu}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTemplate(PAID_SMS_PRESETS.tj)}>
            {p.presetTj}
          </button>
        </div>
        <textarea
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          placeholder={locale === "tj" ? PAID_SMS_PRESETS.tj : PAID_SMS_PRESETS.ru}
          rows={3}
          className="mt-2 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 py-2 font-mono text-xs text-[var(--ink-1)] transition-colors focus:border-[var(--wash-emerald-ink)] focus:outline-none focus:ring-2 focus:ring-[var(--wash-emerald)]"
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {PAID_SMS_PLACEHOLDERS.map((ph) => (
            <button
              key={ph}
              type="button"
              onClick={() => setTemplate((v) => `${v}${v && !v.endsWith(" ") ? " " : ""}{{${ph}}}`)}
              className="rounded bg-[var(--track-c)] px-1.5 py-0.5 font-mono text-xs text-[var(--ink-3)] hover:text-[var(--ink-1)]"
            >
              {`{{${ph}}}`}
            </button>
          ))}
        </div>
        <div className="mt-3 rounded-lg bg-[var(--wash-emerald)] px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--wash-emerald-ink)]">{p.preview}</p>
          <p className="mt-1 text-sm text-[var(--ink-1)]">{preview}</p>
          <p className="mt-1 text-xs text-[var(--ink-4)]">{fill(p.counter, { chars: seg.chars, parts: seg.parts })}</p>
        </div>
      </div>

      <p className="text-xs text-[var(--ink-4)]">
        {p.noBackdated} {p.needs}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-c2)] pt-4">
        {stats ? (
          <p className="text-xs text-[var(--ink-4)]">
            {fill(p.queue, { n: stats.pending })} · {fill(p.sentToday, { n: stats.sent_today })}
            {stats.failed_7d ? ` · ${fill(p.failed7, { n: stats.failed_7d })}` : ""}
            {stats.next_at
              ? ` · ${fill(p.nextAt, { time: new Date(stats.next_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) })}`
              : ""}
          </p>
        ) : (
          <span />
        )}
        <button type="button" onClick={save} disabled={busy || !dirty} className="btn btn-primary btn-sm">
          {busy ? t.common.loading : p.save}
        </button>
      </div>
    </SettingsCard>
  );
}
