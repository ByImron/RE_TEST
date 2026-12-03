"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { DownloadIcon, ShieldIcon, WarningIcon } from "@/components/icons";
import { Field, SettingsCard } from "@/components/settings/SettingsParts";

const FIELD_CLASS =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

type Job = { job: string; last_day: string | null; started_at: string | null; finished_at: string | null; ok: boolean | null; result: string | null };
type FileRow = { path: string; folder: string; name: string; created_at: string | null; size: number | null };
type Status = {
  hasPassword: boolean;
  smtp: boolean;
  imap: boolean;
  cronSecret: boolean;
  lastBackup: Job | null;
  tick: Job | null;
  files: FileRow[];
};
type Preview = {
  meta: { created_at: string; day: string; company: string | null };
  tables: Array<{ table: string; inFile: number; now: number }>;
  ignoredTables: string[];
  missing: { blocking: Array<{ table: string; email: string | null; id: string }>; nulled: number; skippedRows: number; names: string[] };
  accounts?: { recreate: string[]; matched: string[] };
};

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

async function api<T>(body: Record<string, unknown>): Promise<{ ok: boolean; data: T & { error?: string } }> {
  const {
    data: { session },
  } = await createClient().auth.getSession();
  const res = await fetch("/api/backup", {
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

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("ru-RU") : "");
const size = (n: number | null) =>
  n == null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

function Check({ ok, label, value }: { ok: boolean; label: string; value: string }) {
  return (
    <li className="flex items-center gap-2 text-xs">
      <span className={`h-2 w-2 shrink-0 rounded-full ${ok ? "bg-[var(--wash-emerald-ink)]" : "bg-[var(--wash-amber-ink)]"}`} />
      <span className="text-[var(--ink-3)]">{label}:</span>
      <span className={ok ? "text-[var(--ink-2)]" : "text-[var(--wash-amber-ink)]"}>{value}</span>
    </li>
  );
}

// Настройки -> Данные: ночной бэкап (почта + хранилище) и восстановление.
export function BackupSettings({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t } = useLocale();
  const b = t.settings.backups;
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [form, setForm] = useState({ enabled: false, email: "", time: "02:00", keep: "7" });
  const [saved, setSaved] = useState(form);
  const [busy, setBusy] = useState<string | null>(null);
  // восстановление
  const [path, setPath] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirm, setConfirm] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  // Перечитать статус: version + 1 (после «Сделать бэкап сейчас»).
  const [version, setVersion] = useState(0);
  const load = () => setVersion((v) => v + 1);
  // Когда статус прочитан -- от этого момента считается «пульс свежий».
  const [checkedAt, setCheckedAt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api<Status>({ action: "status" }),
      createClient()
        .schema("crm")
        .from("settings")
        .select("backup_enabled, backup_email, backup_time, backup_keep_days")
        .maybeSingle(),
    ]).then(([r, { data }]) => {
      if (cancelled) return;
      setCheckedAt(Date.now());
      if (r.ok) {
        setStatus(r.data);
        setStatusError(null);
      } else setStatusError(r.data.error ?? "error");
      if (data && version === 0) {
        const f = {
          enabled: !!data.backup_enabled,
          email: (data.backup_email as string | null) ?? "",
          time: String(data.backup_time ?? "02:00").slice(0, 5),
          keep: String(data.backup_keep_days ?? 7),
        };
        setForm(f);
        setSaved(f);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const dirty = JSON.stringify(form) !== JSON.stringify(saved);

  const save = async () => {
    const keep = Math.min(60, Math.max(1, Math.round(Number(form.keep) || 7)));
    const email = form.email.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return onMessage(t.common.error, false);
    setBusy("save");
    const { error } = await createClient()
      .schema("crm")
      .from("settings")
      .update({ backup_enabled: form.enabled, backup_email: email || null, backup_time: form.time, backup_keep_days: keep })
      .eq("id", true);
    setBusy(null);
    if (error) return onMessage(error.message, false);
    const f = { ...form, email, keep: String(keep) };
    setForm(f);
    setSaved(f);
    onMessage(b.saved, true);
  };

  const runNow = async () => {
    setBusy("run");
    const r = await api<{ summary?: string }>({ action: "run" });
    setBusy(null);
    onMessage(r.ok ? (r.data.summary ?? b.saved) : (r.data.error ?? t.common.error), r.ok);
    load();
  };

  const download = async (p: string) => {
    const r = await api<{ url?: string }>({ action: "link", path: p });
    if (r.ok && r.data.url) window.location.assign(r.data.url);
    else onMessage(r.data.error ?? t.common.error, false);
  };

  const doPreview = async (p: string) => {
    setPath(p);
    setPreview(null);
    setConfirm("");
    setBusy("preview");
    const r = await api<Preview>({ action: "preview", path: p, password: password || undefined });
    setBusy(null);
    if (r.ok) setPreview(r.data);
    else onMessage(r.data.error ?? t.common.error, false);
  };

  const upload = async (file: File) => {
    setBusy("upload");
    const name = `uploads/${crypto.randomUUID()}.zip`;
    const { error } = await createClient()
      .storage.from("crm-backups")
      .upload(name, file, { contentType: "application/zip", upsert: false });
    setBusy(null);
    if (error) return onMessage(error.message, false);
    await doPreview(name);
  };

  const restore = async () => {
    if (!path) return;
    setBusy("restore");
    const r = await api<{ ok?: boolean }>({ action: "restore", path, password: password || undefined, confirm });
    setBusy(null);
    if (!r.ok) return onMessage(r.data.error ?? t.common.error, false);
    onMessage(b.restored, true);
    setTimeout(() => window.location.reload(), 1500);
  };

  const folderLabel = (f: string) =>
    f === "nightly" ? b.folderNightly : f === "manual" ? b.folderManual : f === "before-restore" ? b.folderBeforeRestore : f;
  const blocking = preview?.missing.blocking ?? [];
  const confirmOk = confirm.trim().toUpperCase() === b.confirmWord;

  return (
    <>
      <SettingsCard title={b.title} hint={b.hint} icon={<ShieldIcon />}>
        <label className="flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
            className="h-4 w-4"
          />
          <span className="text-sm font-semibold text-[var(--ink-2)]">{b.enabled}</span>
        </label>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_120px_120px]">
          <Field label={b.email} hint={b.emailHint}>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              className={FIELD_CLASS}
            />
          </Field>
          <Field label={b.time}>
            <input type="time" value={form.time} onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))} className={FIELD_CLASS} />
          </Field>
          <Field label={b.keepDays}>
            <input
              type="number"
              min="1"
              max="60"
              value={form.keep}
              onChange={(e) => setForm((f) => ({ ...f, keep: e.target.value }))}
              className={FIELD_CLASS}
            />
          </Field>
        </div>
        <p className="text-xs text-[var(--ink-4)]">{b.passwordNote}</p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={runNow}>
            {busy === "run" ? b.running : b.runNow}
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={!!busy || !dirty} onClick={save}>
            {b.save}
          </button>
        </div>

        <div className="border-t border-[var(--border-c2)] pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-4)]">{b.checks}</p>
          {statusError && <p className="mt-2 text-xs text-[var(--wash-amber-ink)]">{statusError}</p>}
          {status && (
            <ul className="mt-2 flex flex-col gap-1">
              <Check ok={status.hasPassword} label={b.checkPassword} value={status.hasPassword ? b.ok : b.missing} />
              <Check ok={status.smtp} label={b.checkSmtp} value={status.smtp ? b.ok : b.missing} />
              <Check ok={status.imap} label={b.checkImap} value={status.imap ? b.ok : b.missing} />
              <Check ok={status.cronSecret} label={b.checkCron} value={status.cronSecret ? b.ok : b.missing} />
              <Check
                ok={!!status.tick?.finished_at && checkedAt - Date.parse(status.tick.finished_at) < 30 * 60_000}
                label={b.checkTick}
                value={status.tick?.finished_at ? `${when(status.tick.finished_at)} · ${status.tick.result ?? ""}` : b.tickNever}
              />
              <Check
                ok={status.lastBackup?.ok !== false}
                label={b.lastBackup}
                value={
                  status.lastBackup?.finished_at
                    ? `${when(status.lastBackup.finished_at)} · ${status.lastBackup.result ?? ""}`
                    : b.never
                }
              />
            </ul>
          )}
        </div>

        <div className="border-t border-[var(--border-c2)] pt-4">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--ink-4)]">{b.files}</p>
          {status && status.files.length === 0 && <p className="mt-2 text-sm text-[var(--ink-5)]">{b.noFiles}</p>}
          <ul className="mt-2 flex flex-col divide-y divide-[var(--border-c2)]">
            {status?.files.slice(0, 30).map((f) => (
              <li key={f.path} className="flex flex-wrap items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs text-[var(--ink-2)]">{f.name}</p>
                  <p className="text-xs text-[var(--ink-5)]">
                    {folderLabel(f.folder)} · {when(f.created_at)} · {size(f.size)}
                  </p>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => download(f.path)}>
                  <DownloadIcon className="h-3.5 w-3.5" /> {b.download}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => doPreview(f.path)}>
                  {b.restore}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </SettingsCard>

      <SettingsCard title={b.restoreTitle} hint={b.restoreHint} icon={<WarningIcon />}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={b.otherPassword} className="min-w-56 flex-1">
            <input
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={FIELD_CLASS}
            />
          </Field>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void upload(file);
            }}
          />
          <button type="button" className="btn btn-secondary btn-md" disabled={!!busy} onClick={() => fileRef.current?.click()}>
            {busy === "upload" ? b.uploading : b.upload}
          </button>
          {path && !preview && (
            <button type="button" className="btn btn-secondary btn-md" disabled={!!busy} onClick={() => doPreview(path)}>
              {busy === "preview" ? b.previewing : b.preview}
            </button>
          )}
        </div>
        {busy === "preview" && <p className="text-sm text-[var(--ink-5)]">{b.previewing}</p>}

        {preview && (
          <div className="flex flex-col gap-3">
            <div>
              <p className="text-sm font-semibold text-[var(--ink-1)]">{fill(b.previewTitle, { date: when(preview.meta.created_at) })}</p>
              {preview.meta.company && <p className="text-xs text-[var(--ink-4)]">{fill(b.previewCompany, { name: preview.meta.company })}</p>}
            </div>
            <div className="max-h-64 overflow-auto rounded-lg border border-[var(--border-c)]">
              <table className="w-full text-xs">
                <thead className="bg-[var(--track-c)] text-[var(--ink-3)]">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-semibold">{b.table}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{b.inFile}</th>
                    <th className="px-3 py-1.5 text-right font-semibold">{b.now}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.tables.map((r) => (
                    <tr key={r.table} className="border-t border-[var(--border-c2)]">
                      <td className="px-3 py-1 font-mono text-[var(--ink-2)]">{r.table}</td>
                      <td className="px-3 py-1 text-right tabular-nums">{r.inFile}</td>
                      <td className={`px-3 py-1 text-right tabular-nums ${r.now !== r.inFile ? "text-[var(--wash-amber-ink)]" : ""}`}>{r.now}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {preview.ignoredTables.length > 0 && (
              <p className="text-xs text-[var(--ink-4)]">{fill(b.ignored, { list: preview.ignoredTables.join(", ") })}</p>
            )}
            {(preview.accounts?.recreate.length ?? 0) > 0 && (
              <p className="rounded-lg border border-[var(--border-c)] bg-[var(--surface-2)] px-3.5 py-2.5 text-sm text-[var(--ink-2)]">
                {fill(b.accountsRecreate, { list: preview.accounts!.recreate.join(", ") })}
              </p>
            )}
            {(preview.accounts?.matched.length ?? 0) > 0 && (
              <p className="text-xs text-[var(--ink-4)]">{fill(b.accountsMatched, { list: preview.accounts!.matched.join(", ") })}</p>
            )}
            {preview.missing.nulled > 0 && <p className="text-xs text-[var(--ink-4)]">{fill(b.nulled, { n: preview.missing.nulled })}</p>}
            {preview.missing.skippedRows > 0 && (
              <p className="text-xs text-[var(--ink-4)]">{fill(b.skipped, { n: preview.missing.skippedRows })}</p>
            )}
            {blocking.length > 0 ? (
              <p className="rounded-lg border border-[var(--wash-amber-border)] bg-[var(--wash-amber)] px-3.5 py-2.5 text-sm text-[var(--wash-amber-ink)]">
                {fill(b.blocking, { list: [...new Set(blocking.map((x) => x.email ?? x.id))].join(", ") })}
              </p>
            ) : (
              <>
                <p className="rounded-lg border border-[var(--wash-amber-border)] bg-[var(--wash-amber)] px-3.5 py-2.5 text-sm text-[var(--wash-amber-ink)]">
                  {b.warning}
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <Field label={fill(b.confirmLabel, { word: b.confirmWord })} className="min-w-56 flex-1">
                    <input value={confirm} onChange={(e) => setConfirm(e.target.value)} className={FIELD_CLASS} autoComplete="off" />
                  </Field>
                  <button type="button" className="btn btn-secondary btn-md" disabled={!!busy} onClick={() => { setPreview(null); setPath(null); }}>
                    {b.cancel}
                  </button>
                  <button type="button" className="btn btn-danger btn-md" disabled={!!busy || !confirmOk} onClick={restore}>
                    {busy === "restore" ? b.restoring : b.doRestore}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </SettingsCard>
    </>
  );
}
