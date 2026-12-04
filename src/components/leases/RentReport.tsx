"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { ExportMenu } from "@/components/ExportMenu";
import { formatCurrency, type Currency } from "@/lib/currency";
import { dayLabel, monthLabel, todayIso } from "@/lib/leases/types";

type Row = {
  month: string;
  direction: "in" | "out";
  currency: Currency;
  accrued: number;
  paid: number;
  overdue: number;
};

type Line = {
  month: string;
  currency: Currency;
  inAccrued: number;
  inPaid: number;
  inOverdue: number;
  outAccrued: number;
  outPaid: number;
  outOverdue: number;
};

type Late = {
  id: string;
  period: string;
  due_date: string;
  amount: number;
  lease: { title: string; landlord: string; currency: Currency } | null;
};

const CARD = "rounded-2xl border border-[var(--border-c)] bg-[var(--surface-1)] shadow-sm";
const FIELD =
  "h-10 rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

const lastDay = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
};

// Аренда -> Отчёт (crm.rent_report, block 096): month by month, what we pay
// for what we rent and what tenants pay us -- charged, paid, overdue -- per
// currency, the net of the two, and the months we are late with.
export function RentReport() {
  const { t } = useLocale();
  const s = t.leases;
  const today = todayIso();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01`);
  const [to, setTo] = useState(today.slice(0, 7));
  const [rows, setRows] = useState<Row[] | null>(null);
  const [late, setLate] = useState<Late[]>([]);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const supabase = createClient().schema("crm");
      const [r, l] = await Promise.all([
        supabase.rpc("rent_report", { p_from: `${from}-01`, p_to: lastDay(to) }),
        supabase
          .from("lease_payments")
          .select("id, period, due_date, amount, lease:leases(title, landlord, currency)")
          .is("paid_on", null)
          .lt("due_date", today)
          .order("due_date"),
      ]);
      if (!alive) return;
      if (r.error) {
        setFailed(r.error.message);
        setRows([]);
        return;
      }
      setFailed(null);
      setRows(
        ((r.data ?? []) as Row[]).map((x) => ({
          ...x,
          accrued: Number(x.accrued),
          paid: Number(x.paid),
          overdue: Number(x.overdue),
        }))
      );
      setLate(((l.data ?? []) as unknown as Late[]).map((x) => ({ ...x, amount: Number(x.amount) })));
    })();
    return () => {
      alive = false;
    };
  }, [from, to, today]);

  const lines = useMemo(() => {
    const m = new Map<string, Line>();
    for (const r of rows ?? []) {
      const key = `${r.month}|${r.currency}`;
      const line =
        m.get(key) ??
        ({ month: r.month, currency: r.currency, inAccrued: 0, inPaid: 0, inOverdue: 0, outAccrued: 0, outPaid: 0, outOverdue: 0 } as Line);
      if (r.direction === "in") {
        line.inAccrued += r.accrued;
        line.inPaid += r.paid;
        line.inOverdue += r.overdue;
      } else {
        line.outAccrued += r.accrued;
        line.outPaid += r.paid;
        line.outOverdue += r.overdue;
      }
      m.set(key, line);
    }
    return [...m.values()].sort((a, b) => (a.currency + a.month).localeCompare(b.currency + b.month));
  }, [rows]);

  const currencies = [...new Set(lines.map((l) => l.currency))];
  const totals = (cur: Currency) =>
    lines
      .filter((l) => l.currency === cur)
      .reduce(
        (a, l) => ({
          inAccrued: a.inAccrued + l.inAccrued,
          inPaid: a.inPaid + l.inPaid,
          inOverdue: a.inOverdue + l.inOverdue,
          outAccrued: a.outAccrued + l.outAccrued,
          outPaid: a.outPaid + l.outPaid,
          outOverdue: a.outOverdue + l.outOverdue,
        }),
        { inAccrued: 0, inPaid: 0, inOverdue: 0, outAccrued: 0, outPaid: 0, outOverdue: 0 }
      );

  const headers = [
    s.reportMonth,
    s.currency,
    `${s.dirIn}: ${s.accrued}`,
    `${s.dirIn}: ${s.paid}`,
    `${s.dirIn}: ${s.overdueCol}`,
    `${s.dirOut}: ${s.accrued}`,
    `${s.dirOut}: ${s.paid}`,
    `${s.dirOut}: ${s.overdueCol}`,
    s.net,
  ];

  const daysLate = (due: string) => Math.max(0, Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-[var(--ink-4)]">{s.reportFrom}</span>
          <input type="month" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className={FIELD} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-[var(--ink-4)]">{s.reportTo}</span>
          <input type="month" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} className={FIELD} />
        </label>
        <div className="ml-auto">
          <ExportMenu
            headers={headers}
            filenameBase={`rent-${from}-${to}`}
            title={`${s.exportTitle} ${monthLabel(`${from}-01`)} — ${monthLabel(`${to}-01`)}`}
            getData={async () =>
              lines.map((l) => [
                monthLabel(l.month),
                l.currency,
                l.inAccrued,
                l.inPaid,
                l.inOverdue,
                l.outAccrued,
                l.outPaid,
                l.outOverdue,
                l.outPaid - l.inPaid,
              ])
            }
          />
        </div>
      </div>
      <p className="text-xs text-[var(--ink-4)]">{s.outHint}</p>

      {failed && <p className="text-sm text-[var(--wash-amber-ink)]">{s.dbBehind}</p>}
      {rows && !failed && lines.length === 0 && <p className="text-sm text-[var(--ink-4)]">{s.noData}</p>}
      {!rows && <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>}

      {currencies.map((cur) => {
        const tot = totals(cur);
        const money = (v: number) => (v ? formatCurrency(v, cur) : "—");
        return (
          <section key={cur} className={`${CARD} overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-right text-sm">
                <thead className="text-xs text-[var(--ink-4)]">
                  <tr>
                    <th rowSpan={2} className="px-4 py-2 text-left font-medium">
                      {s.reportMonth} · {cur}
                    </th>
                    <th colSpan={3} className="border-l border-[var(--border-c2)] px-4 py-2 text-center font-medium">
                      {s.dirIn}
                    </th>
                    <th colSpan={3} className="border-l border-[var(--border-c2)] px-4 py-2 text-center font-medium">
                      {s.dirOut}
                    </th>
                    <th rowSpan={2} className="border-l border-[var(--border-c2)] px-4 py-2 font-medium">
                      {s.net}
                    </th>
                  </tr>
                  <tr>
                    {[0, 1].map((i) => (
                      <FragmentCols key={i} a={s.accrued} b={s.paid} c={s.overdueCol} />
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lines
                    .filter((l) => l.currency === cur)
                    .map((l) => (
                      <tr key={l.month} className="border-t border-[var(--border-c2)]">
                        <td className="px-4 py-2 text-left font-medium text-[var(--ink-2)]">{monthLabel(l.month)}</td>
                        <td className="border-l border-[var(--border-c2)] px-4 py-2">{money(l.inAccrued)}</td>
                        <td className="px-4 py-2">{money(l.inPaid)}</td>
                        <td className={`px-4 py-2 ${l.inOverdue ? "text-[var(--danger,#dc2626)]" : ""}`}>{money(l.inOverdue)}</td>
                        <td className="border-l border-[var(--border-c2)] px-4 py-2">{money(l.outAccrued)}</td>
                        <td className="px-4 py-2">{money(l.outPaid)}</td>
                        <td className={`px-4 py-2 ${l.outOverdue ? "text-[var(--wash-amber-ink)]" : ""}`}>{money(l.outOverdue)}</td>
                        <td className="border-l border-[var(--border-c2)] px-4 py-2 font-medium">
                          {formatCurrency(l.outPaid - l.inPaid, cur)}
                        </td>
                      </tr>
                    ))}
                  <tr className="border-t-2 border-[var(--border-c)] font-semibold text-[var(--ink-1)]">
                    <td className="px-4 py-2 text-left">{s.total}</td>
                    <td className="border-l border-[var(--border-c2)] px-4 py-2">{money(tot.inAccrued)}</td>
                    <td className="px-4 py-2">{money(tot.inPaid)}</td>
                    <td className="px-4 py-2">{money(tot.inOverdue)}</td>
                    <td className="border-l border-[var(--border-c2)] px-4 py-2">{money(tot.outAccrued)}</td>
                    <td className="px-4 py-2">{money(tot.outPaid)}</td>
                    <td className="px-4 py-2">{money(tot.outOverdue)}</td>
                    <td className="border-l border-[var(--border-c2)] px-4 py-2">{formatCurrency(tot.outPaid - tot.inPaid, cur)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      {late.length > 0 && (
        <section className={`${CARD} overflow-hidden`}>
          <h3 className="border-b border-[var(--border-c2)] px-5 py-3 text-sm font-semibold text-[var(--ink-1)]">{s.overdueList}</h3>
          <ul className="divide-y divide-[var(--border-c2)]">
            {late.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-0.5 px-5 py-2.5 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-medium text-[var(--ink-2)]">{p.lease?.title ?? "—"}</span>
                  <span className="text-[var(--ink-4)]"> · {p.lease?.landlord}</span>
                </span>
                <span className="text-[var(--ink-3)]">{monthLabel(p.period)}</span>
                <span className="text-xs text-[var(--ink-4)]">
                  {dayLabel(p.due_date)} · {s.days.replace("{n}", String(daysLate(p.due_date)))}
                </span>
                <span className="font-semibold text-[var(--danger,#dc2626)]">
                  {formatCurrency(p.amount, p.lease?.currency ?? "TJS")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function FragmentCols({ a, b, c }: { a: string; b: string; c: string }) {
  return (
    <>
      <th className="border-l border-[var(--border-c2)] px-4 py-1.5 font-medium">{a}</th>
      <th className="px-4 py-1.5 font-medium">{b}</th>
      <th className="px-4 py-1.5 font-medium">{c}</th>
    </>
  );
}
