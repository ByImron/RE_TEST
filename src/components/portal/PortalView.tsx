"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { formatCurrency, type Currency } from "@/lib/currency";
import type { PortalContract, PortalReply, PortalStatement } from "@/lib/portal/types";

type Phase = "loading" | "login" | "code" | "ready" | "invalid" | "failed";

// "2026-12-05" -> "05.12.2026"
const day = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
};

const CARD = "rounded-2xl border border-[var(--border-c)] bg-[var(--surface-1)] shadow-sm";

// The client's cabinet: ask for a code, enter it, read the statement. All of
// it read-only -- there is not a single control here that changes anything
// in the company's data.
export function PortalView({ token }: { token: string }) {
  const { t, locale, setLocale } = useLocale();
  const s = t.portal;
  const [phase, setPhase] = useState<Phase>("loading");
  const [statement, setStatement] = useState<PortalStatement | null>(null);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);

  const api = useCallback(
    async (action: string, extra: Record<string, unknown> = {}): Promise<PortalReply> => {
      try {
        const res = await fetch("/api/portal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify({ action, token, lang: locale, ...extra }),
        });
        return ((await res.json().catch(() => null)) as PortalReply | null) ?? { status: "error" };
      } catch {
        return { status: "error" };
      }
    },
    [token, locale]
  );

  // One place that turns any answer of /api/portal into what the page shows.
  const handle = useCallback(
    (r: PortalReply) => {
      const minutes = (sec: number) => String(Math.max(1, Math.ceil(sec / 60)));
      switch (r.status) {
        case "ok":
          setStatement(r.statement);
          setMessage(null);
          setPhase("ready");
          break;
        case "need_code":
          setPhase("login");
          break;
        case "sent":
          setPhone(r.phone);
          setMessage(null);
          setCode("");
          setCooldown(60);
          setPhase("code");
          break;
        case "wrong":
          setMessage(r.left > 0 ? s.wrong.replace("{n}", String(r.left)) : s.wrongLast);
          setCode("");
          break;
        case "expired":
          setMessage(s.expired);
          setCode("");
          break;
        case "rate":
          if (r.wait <= 60) {
            setCooldown(r.wait);
            setMessage(null);
          } else setMessage(s.rate.replace("{min}", minutes(r.wait)));
          break;
        case "locked":
          setMessage(s.locked.replace("{min}", minutes(r.wait)));
          break;
        case "no_phone":
          setMessage(s.clientNoPhone);
          break;
        case "sms_failed":
          setMessage(s.smsFailed);
          break;
        case "invalid":
          setPhase("invalid");
          break;
        default:
          setMessage(s.error);
          // Nothing shown yet (the very first request failed): say so instead
          // of an endless "loading".
          setPhase((p) => (p === "loading" ? "failed" : p));
      }
    },
    [s]
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await api("data");
      if (alive) handle(r);
    })();
    return () => {
      alive = false;
    };
    // Load once per link; switching the language must not re-ask the server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  const step = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    const r = await api(action, extra);
    if (r.status === "verified") handle(await api("data"));
    else handle(r);
    setBusy(false);
  };

  const company = statement?.company;

  return (
    <div className="min-h-screen bg-[var(--surface-0)] print:bg-white">
      <header className="border-b border-[var(--border-c)] bg-[var(--surface-1)] print:border-0">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          {company?.logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={company.logo} alt="" className="h-9 w-9 rounded-lg object-contain" />
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-semibold text-[var(--ink-1)]">{company?.name || s.pageTitle}</span>
            {company?.name && <span className="text-xs text-[var(--ink-4)]">{s.pageTitle}</span>}
          </div>
          <div className="flex items-center gap-1 print:hidden">
            {(["ru", "tj"] as const).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setLocale(l)}
                className={`rounded-md px-2 py-1 text-xs font-medium ${locale === l ? "bg-brand-soft text-brand" : "text-[var(--ink-4)]"}`}
              >
                {l === "ru" ? "Рус" : "Тоҷ"}
              </button>
            ))}
            {phase === "ready" && (
              <>
                <button type="button" onClick={() => window.print()} className="btn btn-light btn-sm ml-1 hidden sm:inline-flex">
                  {s.print}
                </button>
                <button type="button" onClick={() => step("logout")} className="btn btn-light btn-sm">
                  {s.logout}
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6">
        {phase === "loading" && <p className="text-sm text-[var(--ink-4)]">{s.loading}</p>}

        {phase === "failed" && (
          <div className={`${CARD} p-6 text-sm text-[var(--ink-2)]`}>{s.error}</div>
        )}

        {phase === "invalid" && (
          <div className={`${CARD} p-6 text-sm text-[var(--ink-2)]`}>{s.invalid}</div>
        )}

        {(phase === "login" || phase === "code") && (
          <div className={`${CARD} mx-auto flex w-full max-w-sm flex-col gap-4 p-6`}>
            <h1 className="text-lg font-semibold text-[var(--ink-1)]">{s.pageTitle}</h1>
            {phase === "login" ? (
              <>
                <p className="text-sm text-[var(--ink-3)]">{s.loginIntro}</p>
                <button type="button" disabled={busy || cooldown > 0} onClick={() => step("start")} className="btn btn-primary btn-md">
                  {s.getCode}
                </button>
              </>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.length === 6) void step("verify", { code });
                }}
                className="flex flex-col gap-3"
              >
                <p className="text-sm text-[var(--ink-3)]">{s.codeSent.replace("{phone}", phone)}</p>
                <label className="flex flex-col gap-1.5">
                  <span className="text-sm font-medium text-[var(--ink-2)]">{s.codeLabel}</span>
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    className="h-12 rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-center font-mono text-xl tracking-[0.4em] text-[var(--ink-1)]"
                  />
                </label>
                <button type="submit" disabled={busy || code.length !== 6} className="btn btn-primary btn-md">
                  {s.enter}
                </button>
                <button
                  type="button"
                  disabled={busy || cooldown > 0}
                  onClick={() => step("start")}
                  className="text-sm text-brand disabled:text-[var(--ink-5)]"
                >
                  {cooldown > 0 ? s.resendIn.replace("{s}", String(cooldown)) : s.resend}
                </button>
              </form>
            )}
            {phase === "login" && cooldown > 0 && (
              <p className="text-xs text-[var(--ink-4)]">{s.resendIn.replace("{s}", String(cooldown))}</p>
            )}
            {message && <p className="text-sm text-[var(--danger,#dc2626)]">{message}</p>}
          </div>
        )}

        {phase === "ready" && statement && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold text-[var(--ink-1)]">
                {s.hello.replace("{name}", statement.client ?? "")}
              </h1>
              <span className="rounded-full bg-[var(--wash-slate)] px-2.5 py-0.5 text-xs text-[var(--wash-slate-ink)] print:hidden">
                {s.readOnly}
              </span>
            </div>
            {statement.contracts.length === 0 && (
              <div className={`${CARD} p-6 text-sm text-[var(--ink-3)]`}>{s.noContracts}</div>
            )}
            {statement.contracts.map((c, i) => (
              <ContractCard key={`${c.number ?? ""}-${i}`} c={c} today={statement.today} />
            ))}
            <footer className="flex flex-col gap-0.5 pb-6 text-xs text-[var(--ink-4)]">
              <span>{s.asOf.replace("{date}", day(statement.today))}</span>
              <span>{s.questions}</span>
              {(company?.address || company?.city) && (
                <span>{[company?.name, company?.city, company?.address].filter(Boolean).join(", ")}</span>
              )}
            </footer>
          </>
        )}
        {phase === "ready" && message && <p className="text-sm text-[var(--danger,#dc2626)]">{message}</p>}
      </main>
    </div>
  );
}

function ContractCard({ c, today }: { c: PortalContract; today: string }) {
  const { t } = useLocale();
  const s = t.portal;
  const cur = c.currency as Currency;
  const money = (v: number) => formatCurrency(Number(v), cur);
  const amount = Number(c.amount);
  const paid = Number(c.paid);
  const pct = amount > 0 ? Math.min(100, Math.round((paid / amount) * 100)) : 0;
  const next = c.schedule.find((r) => Number(r.left) > 0);
  const facts = [
    c.object.floor != null && `${s.floor}: ${c.object.floor}`,
    c.object.rooms != null && `${s.rooms}: ${c.object.rooms}`,
    c.object.area != null && `${s.area}: ${Number(c.object.area)} ${s.sqm}`,
    c.object.block && `${s.block}: ${c.object.block}`,
  ].filter(Boolean) as string[];

  const rowState = (r: PortalContract["schedule"][number]) => {
    const left = Number(r.left);
    if (left <= 0) return { label: s.stPaid, cls: "text-[var(--wash-emerald-ink)]" };
    if (r.date < today) return { label: s.stOverdue, cls: "text-[var(--danger,#dc2626)] font-medium" };
    if (left < Number(r.amount)) return { label: s.stPartly, cls: "text-[var(--wash-amber-ink)]" };
    return { label: s.stUpcoming, cls: "text-[var(--ink-4)]" };
  };

  return (
    <section className={`${CARD} flex flex-col gap-4 p-5 print:break-inside-avoid print:shadow-none`}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-base font-semibold text-[var(--ink-1)]">
            {[c.object.name, c.object.building].filter(Boolean).join(" · ")}
          </h2>
          <p className="text-xs text-[var(--ink-4)]">
            {c.number ? s.contract.replace("{n}", c.number) : s.contractNoNumber}
            {c.signed_date ? ` ${s.signed.replace("{date}", day(c.signed_date))}` : ""}
            {c.company ? ` · ${c.company}` : ""}
          </p>
          {c.object.address && <p className="text-xs text-[var(--ink-4)]">{c.object.address}</p>}
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
            c.status === "completed"
              ? "bg-[var(--wash-emerald)] text-[var(--wash-emerald-ink)]"
              : "bg-[var(--wash-sky)] text-[var(--wash-sky-ink)]"
          }`}
        >
          {c.status === "completed" ? s.contractCompleted : s.contractActive}
        </span>
      </div>

      {facts.length > 0 && <p className="text-sm text-[var(--ink-3)]">{facts.join(" · ")}</p>}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: s.amount, value: money(amount), cls: "text-[var(--ink-1)]" },
          { label: s.paid, value: money(paid), cls: "text-[var(--wash-emerald-ink)]" },
          { label: s.remaining, value: money(Number(c.remaining)), cls: "text-[var(--ink-1)]" },
          {
            label: s.overdue,
            value: Number(c.overdue) > 0 ? money(Number(c.overdue)) : "—",
            cls: Number(c.overdue) > 0 ? "text-[var(--danger,#dc2626)]" : "text-[var(--ink-4)]",
          },
        ].map((x) => (
          <div key={x.label} className="flex flex-col gap-0.5 rounded-xl border border-[var(--border-c2)] bg-[var(--surface-2)] px-3 py-2">
            <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--ink-5)]">{x.label}</span>
            <span className={`text-sm font-semibold ${x.cls}`}>{x.value}</span>
          </div>
        ))}
      </div>

      <div className="h-2 overflow-hidden rounded-full bg-[var(--hover-c2)]" aria-hidden>
        <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${pct}%` }} />
      </div>

      <p className="text-sm text-[var(--ink-2)]">
        {next ? (
          <>
            <span className="text-[var(--ink-4)]">{s.nextPayment}: </span>
            <span className={next.date < today ? "whitespace-nowrap font-semibold text-[var(--danger,#dc2626)]" : "whitespace-nowrap font-semibold"}>
              {day(next.date)} — {money(Number(next.left))}
            </span>
          </>
        ) : (
          <span className="text-[var(--ink-4)]">{s.nothingDue}</span>
        )}
      </p>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-[var(--ink-1)]">{s.schedule}</h3>
        {c.schedule.length === 0 ? (
          <p className="text-sm text-[var(--ink-4)]">{s.noSchedule}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead className="text-xs text-[var(--ink-4)]">
                <tr>
                  <th className="py-1.5 pr-3 text-left font-medium">{s.date}</th>
                  <th className="py-1.5 pr-3 text-right font-medium">{s.sum}</th>
                  <th className="py-1.5 pr-3 text-right font-medium">{s.left}</th>
                  <th className="py-1.5 text-right font-medium">{s.state}</th>
                </tr>
              </thead>
              <tbody>
                {c.schedule.map((r, i) => {
                  const st = rowState(r);
                  return (
                    <tr key={`${r.date}-${i}`} className="border-t border-[var(--border-c2)]">
                      <td className="whitespace-nowrap py-1.5 pr-3 text-[var(--ink-2)]">{day(r.date)}</td>
                      <td className="whitespace-nowrap py-1.5 pr-3 text-right text-[var(--ink-2)]">{money(Number(r.amount))}</td>
                      <td className="whitespace-nowrap py-1.5 pr-3 text-right text-[var(--ink-2)]">
                        {Number(r.left) > 0 ? money(Number(r.left)) : "—"}
                      </td>
                      <td className={`py-1.5 text-right text-xs ${st.cls}`}>{st.label}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-[var(--ink-1)]">{s.receipts}</h3>
        {c.receipts.length === 0 ? (
          <p className="text-sm text-[var(--ink-4)]">{s.noReceipts}</p>
        ) : (
          <ul className="flex flex-col">
            {c.receipts.map((r, i) => (
              <li key={`${r.date}-${i}`} className="flex justify-between border-t border-[var(--border-c2)] py-1.5 text-sm">
                <span className="text-[var(--ink-2)]">{day(r.date)}</span>
                <span className="font-medium text-[var(--wash-emerald-ink)]">{money(Number(r.amount))}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
