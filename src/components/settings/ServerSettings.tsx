"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { ArrowUpRightIcon, DocumentIcon, MailIcon, ShieldIcon } from "@/components/icons";
import { Field, SettingsCard } from "@/components/settings/SettingsParts";
import { ServerError } from "@/components/settings/ServiceKeyNotice";
import { PasswordField } from "@/components/PasswordField";

const FIELD_CLASS =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

type Key =
  | "smtp_host"
  | "smtp_port"
  | "smtp_user"
  | "smtp_pass"
  | "smtp_from"
  | "imap_host"
  | "imap_port"
  | "imap_user"
  | "imap_pass"
  | "backup_password"
  | "telegram_bot_token";

type Status = {
  values: Partial<Record<Key, string | null>>;
  source: Partial<Record<Key, "site" | "env" | null>>;
  smtpReady: boolean;
  scheduler: {
    available: boolean;
    job: boolean | null;
    url: string | null;
    hasSecret: boolean;
    viaVault: boolean;
    viaEnv: boolean;
    lastTick: { finished_at: string | null; started_at: string | null; ok: boolean | null; result: string | null } | null;
  };
  schedulerError?: string | null;
  error?: string;
};

const SECRET: ReadonlySet<Key> = new Set(["smtp_pass", "imap_pass", "backup_password", "telegram_bot_token"]);

async function api(body: Record<string, unknown>): Promise<{ ok: boolean; data: Status & { ok?: boolean } }> {
  const {
    data: { session },
  } = await createClient().auth.getSession();
  const res = await fetch("/api/server-settings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Status & { ok?: boolean };
  return { ok: res.ok && !data.error, data };
}

function randomPassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

// Настройки -> Подключения: everything the server needs besides the three
// Supabase keys of the hosting -- entered here instead of in environment
// variables (block 092, crm.app_secrets; only the server reads them).
export function ServerSettings({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t } = useLocale();
  const s = t.server;
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<Record<Key, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const apply = useCallback((st: Status) => {
    setStatus(st);
    // Plain values fill the form; secrets start empty ("leave empty to keep").
    const next: Partial<Record<Key, string>> = {};
    for (const [k, v] of Object.entries(st.values ?? {})) {
      if (!SECRET.has(k as Key)) next[k as Key] = v ?? "";
    }
    setForm(next);
  }, []);

  useEffect(() => {
    void (async () => {
      const r = await api({ action: "status" });
      if (!r.ok) setLoadError(r.data.error ?? "—");
      else apply(r.data);
    })();
  }, [apply]);

  const save = async (keys: Key[], extra?: Partial<Record<Key, string>>) => {
    const values: Record<string, string> = {};
    for (const k of keys) {
      const v = (extra?.[k] ?? form[k] ?? "").trim();
      // An empty secret field means "keep what is saved", not "delete".
      if (SECRET.has(k) && !v && !(extra && k in extra)) continue;
      values[k] = v;
    }
    setBusy(keys.join());
    const r = await api({ action: "save", values });
    setBusy(null);
    if (!r.ok) {
      onMessage(r.data.error ?? "—", false);
      return;
    }
    apply(r.data);
    const auto = (r.data as { auto?: { scheduler: string | null; webhook: string | null } }).auto;
    const extras = [
      auto?.scheduler === "enabled" ? s.autoScheduler : null,
      auto?.webhook === "connected" ? s.autoWebhook : null,
    ].filter(Boolean);
    onMessage([s.saved, ...extras].join(". "), true);
  };

  const enableJobs = async () => {
    setBusy("jobs");
    const r = await api({ action: "scheduler", url: window.location.origin });
    setBusy(null);
    if (!r.ok) {
      onMessage(r.data.error ?? "—", false);
      return;
    }
    apply(r.data);
    if (r.data.schedulerError) onMessage(s.jobsNoCron.replace("{error}", r.data.schedulerError), false);
    else onMessage(s.jobsEnabled, true);
  };

  const testMail = async () => {
    setBusy("test");
    const r = await api({ action: "test-mail" });
    setBusy(null);
    const ok = r.ok && r.data.ok === true;
    onMessage(ok ? s.testOk : s.testFail.replace("{error}", (r.data as { error?: string }).error ?? "—"), ok);
  };

  if (loadError) return <ServerError message={loadError} />;
  if (!status) return <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>;

  const sched = status.scheduler;
  const jobsOn = sched.available && sched.job === true && sched.hasSecret;
  const legacy = !jobsOn && (sched.viaVault || sched.viaEnv);
  const secretState = (k: Key) =>
    status.source[k] === "site" ? s.secretSet : status.source[k] === "env" ? s.secretSetEnv : s.secretEmpty;

  const text = (k: Key, label: string, opts: { type?: string; placeholder?: string; className?: string } = {}) => (
    <Field label={label} className={opts.className}>
      <input
        type={opts.type ?? "text"}
        value={form[k] ?? ""}
        placeholder={opts.placeholder}
        onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))}
        className={FIELD_CLASS}
      />
    </Field>
  );
  const secret = (k: Key, label: string, className = "") => (
    <Field label={`${label} — ${secretState(k)}`} className={className}>
      <PasswordField
        value={form[k] ?? ""}
        placeholder={status.source[k] ? s.keepPlaceholder : ""}
        autoComplete="new-password"
        onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))}
        className={FIELD_CLASS}
      />
    </Field>
  );

  return (
    <>
      {/* ------------------------------------------------ background tasks */}
      <SettingsCard
        title={s.jobsTitle}
        hint={s.jobsHint}
        icon={<ArrowUpRightIcon />}
        aside={
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
              jobsOn || legacy ? "bg-[var(--wash-emerald)] text-[var(--wash-emerald-ink)]" : "bg-[var(--wash-amber)] text-[var(--wash-amber-ink)]"
            }`}
          >
            {jobsOn || legacy ? s.jobsOn : s.jobsOff}
          </span>
        }
      >
        {!sched.available ? (
          <p className="text-sm text-[var(--wash-amber-ink)]">{s.dbBehind}</p>
        ) : (
          <>
            {legacy && <p className="text-xs text-[var(--ink-4)]">{s.jobsLegacy}</p>}
            {jobsOn && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-[var(--ink-4)]">{s.jobsAddress}:</dt>
                <dd className="break-all text-[var(--ink-2)]">{sched.url}</dd>
                <dt className="text-[var(--ink-4)]">{s.jobsLast}:</dt>
                <dd className="text-[var(--ink-2)]">
                  {sched.lastTick?.finished_at
                    ? `${new Date(sched.lastTick.finished_at).toLocaleString("ru-RU")} — ${sched.lastTick.result ?? ""}`
                    : s.jobsNever}
                </dd>
              </dl>
            )}
            <button
              type="button"
              onClick={() => void enableJobs()}
              disabled={busy !== null}
              className={`btn btn-md self-start ${jobsOn ? "btn-light" : "btn-primary"}`}
            >
              {busy === "jobs"
                ? t.common.loading
                : jobsOn && sched.url !== window.location.origin
                  ? s.jobsReenable.replace("{url}", window.location.origin)
                  : s.jobsEnable}
            </button>
          </>
        )}
      </SettingsCard>

      {/* ------------------------------------------------ mail */}
      <SettingsCard title={s.mailTitle} hint={s.mailHint} icon={<MailIcon />}>
        <div className="grid gap-3 sm:grid-cols-[1fr_110px]">
          {text("smtp_host", s.smtpHost, { placeholder: "smtp.gmail.com" })}
          {text("smtp_port", s.smtpPort, { placeholder: "465" })}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {text("smtp_user", s.smtpUser, { type: "email", placeholder: "company@gmail.com" })}
          {secret("smtp_pass", s.smtpPass)}
        </div>
        {text("smtp_from", s.smtpFrom, { type: "email" })}
        <details className="rounded-lg border border-[var(--border-c2)] px-3 py-2">
          <summary className="cursor-pointer text-[13px] font-semibold text-[var(--ink-2)]">{s.imapTitle}</summary>
          <p className="mt-1 text-xs text-[var(--ink-5)]">{s.imapHint}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_110px]">
            {text("imap_host", s.imapHost, { placeholder: "imap.gmail.com" })}
            {text("imap_port", s.imapPort, { placeholder: "993" })}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {text("imap_user", s.imapUser)}
            {secret("imap_pass", s.imapPass)}
          </div>
        </details>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() =>
              void save(["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_from", "imap_host", "imap_port", "imap_user", "imap_pass"])
            }
            className="btn btn-primary btn-md"
          >
            {busy?.startsWith("smtp_host") ? s.saving : s.save}
          </button>
          <button type="button" disabled={busy !== null || !status.smtpReady} onClick={() => void testMail()} className="btn btn-light btn-md">
            {busy === "test" ? s.testing : s.testMail}
          </button>
        </div>
      </SettingsCard>

      {/* ------------------------------------------------ telegram */}
      <SettingsCard title={s.tgTitle} hint={s.tgHint} icon={<ArrowUpRightIcon />}>
        {secret("telegram_bot_token", s.tgToken)}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy !== null || !(form.telegram_bot_token ?? "").trim()}
            onClick={() => void save(["telegram_bot_token"])}
            className="btn btn-primary btn-md"
          >
            {busy === "telegram_bot_token" ? s.saving : s.save}
          </button>
          {status.source.telegram_bot_token === "site" && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void save(["telegram_bot_token"], { telegram_bot_token: "" })}
              className="btn btn-light btn-md"
            >
              {s.remove}
            </button>
          )}
        </div>
      </SettingsCard>

      {/* ------------------------------------------------ backup password */}
      <SettingsCard title={s.backupTitle} hint={s.backupHint} icon={<DocumentIcon />}>
        <div className="flex flex-wrap items-end gap-2">
          {secret("backup_password", s.backupPassword, "min-w-60 flex-1")}
          <button
            type="button"
            onClick={() => setForm((f) => ({ ...f, backup_password: randomPassword() }))}
            className="btn btn-light btn-md"
          >
            <ShieldIcon className="h-4 w-4" /> {s.generate}
          </button>
        </div>
        <button
          type="button"
          disabled={busy !== null || !(form.backup_password ?? "").trim()}
          onClick={() => void save(["backup_password"])}
          className="btn btn-primary btn-md self-start"
        >
          {busy === "backup_password" ? s.saving : s.save}
        </button>
      </SettingsCard>
    </>
  );
}
