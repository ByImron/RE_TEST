"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { Toast, type ToastType } from "@/components/Toast";
import { LockIcon, WhatsAppIcon } from "@/components/icons";
import { ServerError } from "@/components/settings/ServiceKeyNotice";
import { isWhatsAppPhone, normalizeTjPhone } from "@/lib/phone";

type Status = {
  active: boolean;
  created_at?: string;
  last_used_at?: string | null;
  locked?: boolean;
  phone: string | null;
};

const when = (ts: string | null | undefined, locale: string) =>
  ts
    ? new Date(ts).toLocaleString(locale === "tj" ? "tg-TJ" : "ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

// «Кабинет клиента» on the client page (block 097). Everything goes through
// /api/portal/link: the portal tables are closed to browsers, staff included.
// A new link is shown exactly once -- the database keeps only its hash -- so
// it is copied, sent by SMS or WhatsApp right here, or made anew later.
export function ClientPortalCard({
  clientId,
  phone,
  canWrite,
}: {
  clientId: string;
  phone: string | null;
  canWrite: boolean;
}) {
  const { t, locale } = useLocale();
  const s = t.portal;
  const confirm = useConfirm();
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: ToastType } | null>(null);

  const call = useCallback(
    async (body: Record<string, unknown>) => {
      const {
        data: { session },
      } = await createClient().auth.getSession();
      const res = await fetch("/api/portal/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ clientId, lang: locale, ...body }),
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : `HTTP ${res.status}`);
      return json;
    },
    [clientId, locale]
  );

  const load = useCallback(async () => {
    try {
      setStatus((await call({ action: "status" })) as Status);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : s.loadFailed);
    }
  }, [call, s.loadFailed]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const next = (await call({ action: "status" })) as Status;
        if (alive) setStatus(next);
      } catch (e) {
        if (alive) setLoadError(e instanceof Error ? e.message : null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [call]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setToast({ message: e instanceof Error ? e.message : t.common.error, type: "error" });
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      if (status?.active && !(await confirm(s.recreateConfirm, { danger: true }))) return;
      const r = await call({ action: "create" });
      setUrl(r.url as string);
      setToast({ message: s.created, type: "success" });
      await load();
    });

  const revoke = () =>
    run(async () => {
      if (!(await confirm(s.revokeConfirm, { danger: true }))) return;
      await call({ action: "revoke" });
      setUrl(null);
      setToast({ message: s.revoked, type: "success" });
      await load();
    });

  const sendSms = () =>
    run(async () => {
      if (!url) return;
      const r = await call({ action: "sms", token: url.split("/c/")[1] ?? "" });
      setToast({ message: s.smsSent.replace("{phone}", String(r.phone ?? "")), type: "success" });
    });

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setToast({ message: s.copied, type: "success" });
    } catch {
      setToast({ message: url, type: "success" });
    }
  };

  const waHref =
    url && isWhatsAppPhone(phone)
      ? `https://wa.me/${normalizeTjPhone(phone)}?text=${encodeURIComponent(s.waText.replace("{url}", url))}`
      : null;

  return (
    <section className="animate-fade-up flex flex-col gap-3 rounded-xl border border-[var(--border-c)] bg-[var(--surface-1)] p-5 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
          <LockIcon className="h-4 w-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-[var(--ink-1)]">{s.cardTitle}</h3>
          <p className="text-xs text-[var(--ink-4)]">{s.cardHint}</p>
        </div>
        {canWrite && status && (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={create} disabled={busy} className="btn btn-primary btn-sm">
              {status.active ? s.recreate : s.create}
            </button>
            {status.active && (
              <button type="button" onClick={revoke} disabled={busy} className="btn btn-light btn-sm">
                {s.revoke}
              </button>
            )}
          </div>
        )}
      </div>

      {loadError && <ServerError message={loadError} />}

      {status && (
        <div className="flex flex-col gap-1 text-sm">
          {status.active ? (
            <p className="text-[var(--ink-2)]">
              <span className="font-medium text-[var(--wash-emerald-ink)]">
                {s.statusActive.replace("{date}", when(status.created_at, locale))}
              </span>
              <span className="text-[var(--ink-4)]">
                {" · "}
                {status.last_used_at ? s.lastUsed.replace("{date}", when(status.last_used_at, locale)) : s.neverUsed}
              </span>
            </p>
          ) : (
            <p className="text-[var(--ink-4)]">{s.statusNone}</p>
          )}
          {status.locked && <p className="text-[var(--wash-amber-ink)]">{s.statusLocked}</p>}
          {status.phone ? (
            <p className="text-xs text-[var(--ink-4)]">{s.codeGoesTo.replace("{phone}", status.phone)}</p>
          ) : (
            <p className="text-xs text-[var(--wash-amber-ink)]">{s.noPhone}</p>
          )}
        </div>
      )}

      {url && (
        <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-c2)] bg-[var(--surface-2)] p-3">
          <input
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            className="h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 font-mono text-xs text-[var(--ink-1)]"
          />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={copy} className="btn btn-secondary btn-sm">
              {s.copy}
            </button>
            {status?.phone && (
              <button type="button" onClick={sendSms} disabled={busy} className="btn btn-secondary btn-sm">
                {s.sendSms}
              </button>
            )}
            {waHref && (
              <a href={waHref} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
                <WhatsAppIcon className="h-4 w-4" />
                {s.whatsapp}
              </a>
            )}
          </div>
          <p className="text-xs text-[var(--ink-4)]">{s.onceHint}</p>
        </div>
      )}

      <Toast message={toast?.message ?? null} type={toast?.type ?? "success"} onDismiss={() => setToast(null)} />
    </section>
  );
}
