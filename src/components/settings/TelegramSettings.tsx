"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { CalendarIcon, MailIcon, UsersIcon } from "@/components/icons";
import { Field, SettingsCard } from "@/components/settings/SettingsParts";
import { ServerError } from "@/components/settings/ServiceKeyNotice";

const FIELD_CLASS =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

type Recipient = {
  id: string;
  chat_id: number;
  user_id: string;
  email: string | null;
  label: string | null;
  lang: "ru" | "tj";
  morning: boolean;
  evening: boolean;
  backup: boolean;
  active: boolean;
  last_sent_at: string | null;
  last_error: string | null;
};

type Status = {
  hasToken: boolean;
  bot: { username: string } | null;
  botError: string | null;
  webhook: { url: string; pending: number; lastError: string | null } | null;
  webhookUrl: string;
  webhookOk: boolean;
  recipients: Recipient[];
  candidates: Array<{ id: string; role: string; email: string | null }>;
};

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

async function api<T>(body: Record<string, unknown>): Promise<{ ok: boolean; data: T & { error?: string } }> {
  const {
    data: { session },
  } = await createClient().auth.getSession();
  const res = await fetch("/api/telegram", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { ok: res.ok && !data.error, data };
}

// Настройки -> Telegram: бот, расписание, кто получает отчёты.
export function TelegramSettings({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t, locale } = useLocale();
  const g = t.settings.telegram;
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    void createClient()
      .auth.getUser()
      .then(({ data }) => setMe(data.user?.id ?? null));
  }, []);
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [morning, setMorning] = useState("08:00");
  const [evening, setEvening] = useState("19:00");
  const [savedTimes, setSavedTimes] = useState({ morning: "08:00", evening: "19:00" });
  const [invite, setInvite] = useState({ userId: "", lang: "ru", morning: true, evening: true, backup: false });
  const [link, setLink] = useState<string | null>(null);

  // Перечитать статус: version + 1 (после «Подключить бота»).
  const [version, setVersion] = useState(0);
  const load = () => setVersion((v) => v + 1);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api<Status>({ action: "status" }),
      createClient().schema("crm").from("settings").select("tg_morning_time, tg_evening_time").maybeSingle(),
    ]).then(([r, { data }]) => {
      if (cancelled) return;
      if (r.ok) {
        setStatus(r.data);
        setLoadError(null);
        setInvite((v) => (v.userId ? v : { ...v, userId: r.data.candidates[0]?.id ?? "" }));
      } else setLoadError(r.data.error ?? "error");
      if (data) {
        const m = String(data.tg_morning_time ?? "08:00").slice(0, 5);
        const e = String(data.tg_evening_time ?? "19:00").slice(0, 5);
        setMorning(m);
        setEvening(e);
        setSavedTimes({ morning: m, evening: e });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const run = async (body: Record<string, unknown>, okText?: string) => {
    setBusy(true);
    const r = await api<{ url?: string; summary?: string }>(body);
    setBusy(false);
    if (!r.ok) onMessage(r.data.error ?? t.common.error, false);
    else if (okText) onMessage(r.data.summary ?? okText, true);
    return r;
  };

  const saveTimes = async () => {
    setBusy(true);
    const { error } = await createClient()
      .schema("crm")
      .from("settings")
      .update({ tg_morning_time: morning, tg_evening_time: evening })
      .eq("id", true);
    setBusy(false);
    if (error) return onMessage(error.message, false);
    setSavedTimes({ morning, evening });
    onMessage(g.saved, true);
  };

  const patchRecipient = async (id: string, patch: Partial<Recipient>) => {
    const { error } = await createClient().schema("crm").from("telegram_recipients").update(patch).eq("id", id);
    if (error) return onMessage(error.message, false);
    setStatus((s) => (s ? { ...s, recipients: s.recipients.map((r) => (r.id === id ? { ...r, ...patch } : r)) } : s));
  };

  const removeRecipient = async (id: string) => {
    if (!window.confirm(g.removeConfirm)) return;
    const { error } = await createClient().schema("crm").from("telegram_recipients").delete().eq("id", id);
    if (error) return onMessage(error.message, false);
    setStatus((s) => (s ? { ...s, recipients: s.recipients.filter((r) => r.id !== id) } : s));
  };

  const createLink = async () => {
    const r = await run({ action: "link", ...invite });
    if (r.ok && r.data.url) setLink(r.data.url);
  };

  if (loadError) {
    return (
      <SettingsCard title={g.title} hint={g.hint} icon={<MailIcon />}>
        <ServerError message={loadError} />
      </SettingsCard>
    );
  }
  if (!status) {
    return (
      <SettingsCard title={g.title} hint={g.hint} icon={<MailIcon />}>
        <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>
      </SettingsCard>
    );
  }

  // One tap for the admin: a personal link, Start in Telegram, done.
  const subscribed = !!me && status.recipients.some((r) => r.user_id === me && r.active);
  const subscribeMe = async () => {
    if (!me) return;
    const r = await run({ action: "link", userId: me, lang: locale, morning: true, evening: true, backup: true });
    if (r.ok && r.data.url) window.open(r.data.url, "_blank", "noopener");
  };

  const roleName = (role: string) => (role === "admin" ? g.roleAdmin : g.roleDirector);
  const timesDirty = morning !== savedTimes.morning || evening !== savedTimes.evening;

  return (
    <>
      <SettingsCard title={g.title} hint={g.hint} icon={<MailIcon />}>
        {!status.hasToken ? (
          <p className="rounded-lg border border-[var(--wash-amber-border)] bg-[var(--wash-amber)] px-3.5 py-2.5 text-sm text-[var(--wash-amber-ink)]">
            {g.noToken}
          </p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${status.webhookOk ? "bg-[var(--wash-emerald-ink)]" : "bg-[var(--wash-amber-ink)]"}`}
              />
              <div className="flex flex-col">
                <span className="text-sm font-semibold text-[var(--ink-2)]">
                  {status.bot ? fill(g.bot, { name: status.bot.username }) : status.botError}
                </span>
                <span className="text-xs text-[var(--ink-5)]">{status.webhookOk ? g.webhookOk : g.webhookOff}</span>
                {status.webhook?.lastError && (
                  <span className="text-xs text-[var(--wash-amber-ink)]">{fill(g.webhookError, { err: status.webhook.lastError })}</span>
                )}
              </div>
            </div>
            {status.webhookOk && (
              <div className="flex flex-col items-start gap-1">
                {subscribed ? (
                  <span className="text-sm font-medium text-[var(--wash-emerald-ink)]">{g.selfSubscribed}</span>
                ) : (
                  <>
                    <button type="button" disabled={busy || !me} className="btn btn-primary btn-sm" onClick={() => void subscribeMe()}>
                      {g.selfSubscribe}
                    </button>
                    <span className="text-xs text-[var(--ink-5)]">{g.selfSubscribeHint}</span>
                  </>
                )}
              </div>
            )}
            <button
              type="button"
              disabled={busy}
              className={`btn btn-sm ${status.webhookOk ? "btn-secondary" : "btn-primary"}`}
              onClick={async () => {
                const r = await run({ action: "setup" }, g.setupDone);
                if (r.ok) load();
              }}
            >
              {g.setup}
            </button>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title={g.scheduleTitle} hint={g.scheduleHint} icon={<CalendarIcon />}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={g.morningTime} className="w-36">
            <input type="time" value={morning} onChange={(e) => setMorning(e.target.value)} className={FIELD_CLASS} />
          </Field>
          <Field label={g.eveningTime} className="w-36">
            <input type="time" value={evening} onChange={(e) => setEvening(e.target.value)} className={FIELD_CLASS} />
          </Field>
          <button type="button" className="btn btn-primary btn-md" disabled={busy || !timesDirty} onClick={saveTimes}>
            {g.save}
          </button>
        </div>
      </SettingsCard>

      <SettingsCard title={g.recipientsTitle} icon={<UsersIcon />}>
        {status.recipients.length === 0 && <p className="text-sm text-[var(--ink-5)]">{g.noRecipients}</p>}
        <ul className="flex flex-col gap-2">
          {status.recipients.map((r) => (
            <li key={r.id} className="rounded-xl border border-[var(--border-c)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[var(--ink-1)]">
                    {r.email ?? "—"}
                    {!r.active && <span className="ml-2 text-xs font-normal text-[var(--wash-amber-ink)]">{g.paused}</span>}
                  </p>
                  <p className="truncate text-xs text-[var(--ink-5)]">
                    {r.label}
                    {r.last_sent_at ? ` · ${fill(g.lastSent, { time: new Date(r.last_sent_at).toLocaleString("ru-RU") })}` : ""}
                    {r.last_error ? ` · ${fill(g.error, { err: r.last_error })}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy || !r.active}
                    className="btn btn-secondary btn-sm"
                    onClick={() => run({ action: "send", chatId: r.chat_id, kind: "morning" }, g.sent)}
                  >
                    {g.sendNow}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="btn btn-secondary btn-sm"
                    onClick={() => run({ action: "send", chatId: r.chat_id, kind: "test" }, g.sent)}
                  >
                    {g.test}
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => patchRecipient(r.id, { active: !r.active })}>
                    {r.active ? g.pause : g.resume}
                  </button>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => removeRecipient(r.id)}>
                    {g.remove}
                  </button>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--ink-3)]">
                {(
                  [
                    ["morning", g.kindMorning],
                    ["evening", g.kindEvening],
                    ["backup", g.kindBackup],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="flex cursor-pointer items-center gap-1.5">
                    <input type="checkbox" checked={r[k]} onChange={(e) => patchRecipient(r.id, { [k]: e.target.checked })} />
                    {label}
                  </label>
                ))}
                <select
                  value={r.lang}
                  onChange={(e) => patchRecipient(r.id, { lang: e.target.value === "tj" ? "tj" : "ru" })}
                  className="h-7 rounded-md border border-[var(--field-border)] bg-[var(--field-bg)] px-1.5 text-xs"
                  aria-label={g.lang}
                >
                  <option value="ru">Русский</option>
                  <option value="tj">Тоҷикӣ</option>
                </select>
              </div>
            </li>
          ))}
        </ul>

        <div className="flex flex-col gap-3 border-t border-[var(--border-c2)] pt-4">
          <p className="text-sm font-semibold text-[var(--ink-2)]">{g.invite}</p>
          {status.candidates.length === 0 ? (
            <p className="text-sm text-[var(--ink-5)]">{g.noCandidates}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <Field label={g.person} className="min-w-56 flex-1">
                  <select
                    value={invite.userId}
                    onChange={(e) => setInvite((v) => ({ ...v, userId: e.target.value }))}
                    className={FIELD_CLASS}
                  >
                    {status.candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.email ?? c.id} · {roleName(c.role)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={g.lang} className="w-36">
                  <select
                    value={invite.lang}
                    onChange={(e) => setInvite((v) => ({ ...v, lang: e.target.value }))}
                    className={FIELD_CLASS}
                  >
                    <option value="ru">Русский</option>
                    <option value="tj">Тоҷикӣ</option>
                  </select>
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-sm text-[var(--ink-2)]">
                {(
                  [
                    ["morning", g.kindMorning],
                    ["evening", g.kindEvening],
                    ["backup", g.kindBackup],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={invite[k]}
                      onChange={(e) => setInvite((v) => ({ ...v, [k]: e.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
                <button
                  type="button"
                  className="btn btn-primary btn-sm ml-auto"
                  disabled={busy || !status.hasToken || !invite.userId}
                  onClick={createLink}
                >
                  {g.createLink}
                </button>
              </div>
              {link && (
                <div className="rounded-lg bg-[var(--wash-sky)] px-3 py-2.5">
                  <p className="text-xs text-[var(--wash-sky-ink)]">{g.linkReady}</p>
                  <div className="mt-1.5 flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded bg-[var(--surface-1)] px-2 py-1 text-xs">{link}</code>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={async () => {
                        await navigator.clipboard.writeText(link).catch(() => undefined);
                        onMessage(g.copied, true);
                      }}
                    >
                      {g.copy}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </SettingsCard>
    </>
  );
}
