"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useAccess } from "@/lib/auth/useRole";
import { useConfirm } from "@/components/ConfirmDialog";
import { Toast, type ToastType } from "@/components/Toast";
import { PlusIcon } from "@/components/icons";
import { formatCurrency, type Currency } from "@/lib/currency";
import { LeaseForm } from "./LeaseForm";
import { LeasePayModal } from "./LeasePayModal";
import {
  dayLabel,
  monthLabel,
  sumByCurrency,
  todayIso,
  type Lease,
  type LeasePayment,
} from "@/lib/leases/types";

const CARD = "rounded-2xl border border-[var(--border-c)] bg-[var(--surface-1)] shadow-sm";

function Amounts({ sums }: { sums: Partial<Record<Currency, number>> }) {
  const parts = (Object.entries(sums) as Array<[Currency, number]>).filter(([, v]) => v);
  if (parts.length === 0) return <span>—</span>;
  return <span>{parts.map(([c, v]) => formatCurrency(v, c)).join(" · ")}</span>;
}

// «Мы арендуем» (block 096): what the company rents itself -- the list, the
// monthly schedule of each lease and paying a month through the till.
export function LeasesPanel() {
  const { t } = useLocale();
  const s = t.leases;
  const { canManageFinance } = useAccess();
  const confirm = useConfirm();
  const [leases, setLeases] = useState<Lease[] | null>(null);
  const [payments, setPayments] = useState<LeasePayment[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<Lease | "new" | null>(null);
  const [paying, setPaying] = useState<{ lease: Lease; payment: LeasePayment } | null>(null);
  const [toast, setToast] = useState<{ message: string; type: ToastType } | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const today = todayIso();

  useEffect(() => {
    let alive = true;
    void (async () => {
      const supabase = createClient().schema("crm");
      // Open-ended leases get their next months (once a day is enough; a
      // repeat changes nothing).
      await supabase.rpc("leases_extend");
      const [l, p] = await Promise.all([
        supabase
          .from("leases")
          .select("*, client:clients(name), building:buildings(name)")
          .order("ended_on", { ascending: true, nullsFirst: true })
          .order("title"),
        supabase.from("lease_payments").select("*").order("period"),
      ]);
      if (!alive) return;
      if (l.error) {
        setUnavailable(true);
        return;
      }
      setLeases((l.data ?? []) as Lease[]);
      setPayments(
        ((p.data ?? []) as LeasePayment[]).map((x) => ({ ...x, amount: Number(x.amount) }))
      );
    })();
    return () => {
      alive = false;
    };
  }, [version]);

  const byLease = useMemo(() => {
    const m = new Map<string, LeasePayment[]>();
    for (const p of payments) m.set(p.lease_id, [...(m.get(p.lease_id) ?? []), p]);
    return m;
  }, [payments]);

  const leaseById = useMemo(() => new Map((leases ?? []).map((l) => [l.id, l])), [leases]);
  const currencyOf = (p: LeasePayment) => leaseById.get(p.lease_id)?.currency ?? "TJS";
  const thisMonth = today.slice(0, 7);

  if (unavailable) return <p className="text-sm text-[var(--wash-amber-ink)]">{s.dbBehind}</p>;
  if (!leases) return <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>;

  const monthDue = payments.filter((p) => p.period.slice(0, 7) === thisMonth);
  const overdue = payments.filter((p) => !p.paid_on && p.due_date < today);

  const remove = async (l: Lease) => {
    if (!(await confirm(s.deleteConfirm.replace("{name}", l.title), { danger: true }))) return;
    const { error } = await createClient().schema("crm").from("leases").delete().eq("id", l.id);
    if (error) setToast({ message: error.hint === "lease_has_payments" ? s.hasPayments : error.message, type: "error" });
    else {
      setToast({ message: s.deleted, type: "success" });
      reload();
    }
  };

  const unpay = async (p: LeasePayment) => {
    if (!(await confirm(s.unpayConfirm.replace("{month}", monthLabel(p.period)), { danger: true }))) return;
    const { error } = await createClient().schema("crm").rpc("lease_unpay", { p_payment: p.id });
    if (error) setToast({ message: error.message, type: "error" });
    else {
      setToast({ message: s.unpaidDone, type: "success" });
      reload();
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-[var(--ink-4)]">{s.inSubtitle}</p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className={`${CARD} px-5 py-4`}>
          <p className="text-xs text-[var(--ink-4)]">{s.monthIn}</p>
          <p className="mt-1 text-lg font-semibold text-[var(--ink-1)]">
            <Amounts sums={sumByCurrency(monthDue, currencyOf, (p) => p.amount)} />
          </p>
        </div>
        <div className={`${CARD} px-5 py-4`}>
          <p className="text-xs text-[var(--ink-4)]">{s.debtIn}</p>
          <p className={`mt-1 text-lg font-semibold ${overdue.length ? "text-[var(--danger,#dc2626)]" : "text-[var(--ink-1)]"}`}>
            {overdue.length ? <Amounts sums={sumByCurrency(overdue, currencyOf, (p) => p.amount)} /> : s.noDebt}
          </p>
        </div>
      </div>

      {canManageFinance && (
        <div>
          <button type="button" onClick={() => setEditing("new")} className="btn btn-primary btn-md inline-flex items-center gap-2">
            <PlusIcon className="h-4 w-4" />
            {s.add}
          </button>
        </div>
      )}

      {leases.length === 0 ? (
        <p className="text-sm text-[var(--ink-4)]">{s.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {leases.map((l) => {
            const rows = byLease.get(l.id) ?? [];
            const debt = rows.filter((p) => !p.paid_on && p.due_date < today);
            const next = rows.find((p) => !p.paid_on && p.due_date >= today);
            const closed = !!l.ended_on && l.ended_on < today;
            const isOpen = open === l.id;
            return (
              <li key={l.id} className={`${CARD} overflow-hidden ${closed ? "opacity-70" : ""}`}>
                <button
                  type="button"
                  onClick={() => setOpen(isOpen ? null : l.id)}
                  aria-expanded={isOpen}
                  className="flex w-full flex-wrap items-start gap-x-4 gap-y-1 px-5 py-4 text-left hover:bg-[var(--surface-2)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-[var(--ink-1)]">{l.title}</span>
                    <span className="block text-xs text-[var(--ink-4)]">
                      {s.kinds[l.kind]} · {l.landlord}
                      {l.client?.name ? ` · ${l.client.name}` : ""}
                      {l.building?.name ? ` · ${l.building.name}` : ""}
                    </span>
                    <span className="block text-xs text-[var(--ink-5)]">
                      {dayLabel(l.start_date)} — {l.ended_on ? `${dayLabel(l.ended_on)} (${s.closed})` : l.end_date ? dayLabel(l.end_date) : s.openEnded}
                    </span>
                  </span>
                  <span className="flex flex-col items-end text-sm">
                    <span className="font-semibold text-[var(--ink-1)]">
                      {formatCurrency(Number(l.monthly_amount), l.currency)} <span className="text-xs font-normal text-[var(--ink-4)]">{s.perMonth}</span>
                    </span>
                    {debt.length > 0 ? (
                      <span className="text-xs font-medium text-[var(--danger,#dc2626)]">
                        {s.debt}: {formatCurrency(debt.reduce((a, p) => a + p.amount, 0), l.currency)}
                      </span>
                    ) : next ? (
                      <span className="text-xs text-[var(--ink-4)]">
                        {s.nextDue}: {dayLabel(next.due_date)}
                      </span>
                    ) : null}
                  </span>
                </button>

                {isOpen && (
                  <div className="border-t border-[var(--border-c2)] px-5 py-4">
                    <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-4)]">
                      {l.landlord_phone && (
                        <a href={`tel:${l.landlord_phone}`} className="text-[var(--ink-2)] underline">
                          {l.landlord_phone}
                        </a>
                      )}
                      {l.address && <span>{l.address}</span>}
                      {l.deposit ? (
                        <span>
                          {s.deposit}: {formatCurrency(Number(l.deposit), l.currency)}
                        </span>
                      ) : null}
                      {l.notes && <span className="basis-full">{l.notes}</span>}
                      {canManageFinance && (
                        <span className="ml-auto flex gap-2">
                          <button type="button" onClick={() => setEditing(l)} className="btn btn-light btn-xs">
                            {s.edit}
                          </button>
                          <button type="button" onClick={() => void remove(l)} className="btn btn-danger-soft btn-xs">
                            {s.delete}
                          </button>
                        </span>
                      )}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[480px] border-collapse text-left text-sm">
                        <thead className="text-xs text-[var(--ink-4)]">
                          <tr>
                            <th className="py-2 pr-3 font-medium">{s.period}</th>
                            <th className="py-2 pr-3 font-medium">{s.due}</th>
                            <th className="py-2 pr-3 text-right font-medium">{s.amount}</th>
                            <th className="py-2 pr-3 font-medium">{s.status}</th>
                            <th className="py-2" />
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((p) => {
                            const late = !p.paid_on && p.due_date < today;
                            return (
                              <tr key={p.id} className="border-t border-[var(--border-c2)]">
                                <td className="py-2 pr-3 font-medium text-[var(--ink-2)]">{monthLabel(p.period)}</td>
                                <td className="py-2 pr-3 text-[var(--ink-3)]">{dayLabel(p.due_date)}</td>
                                <td className="py-2 pr-3 text-right">{formatCurrency(p.amount, l.currency)}</td>
                                <td
                                  className={`py-2 pr-3 text-xs ${
                                    p.paid_on
                                      ? "text-[var(--wash-emerald-ink)]"
                                      : late
                                        ? "font-medium text-[var(--danger,#dc2626)]"
                                        : "text-[var(--ink-4)]"
                                  }`}
                                >
                                  {p.paid_on
                                    ? (p.finance_entry_id ? s.paidOn : s.paidNoTill).replace("{date}", dayLabel(p.paid_on))
                                    : late
                                      ? s.overdue
                                      : s.unpaid}
                                </td>
                                <td className="py-2 text-right">
                                  {canManageFinance &&
                                    (p.paid_on ? (
                                      <button type="button" onClick={() => void unpay(p)} className="btn btn-light btn-xs">
                                        {s.unpay}
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setPaying({ lease: l, payment: p })}
                                        className={`btn btn-xs ${late ? "btn-primary" : "btn-secondary"}`}
                                      >
                                        {s.pay}
                                      </button>
                                    ))}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <LeaseForm
          lease={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setToast({ message: s.saved, type: "success" });
            reload();
          }}
        />
      )}
      {paying && (
        <LeasePayModal
          lease={paying.lease}
          payment={paying.payment}
          onClose={() => setPaying(null)}
          onPaid={(fromTill) => {
            setPaying(null);
            setToast({ message: fromTill ? s.payDone : s.payDoneNoTill, type: "success" });
            reload();
          }}
        />
      )}
      <Toast message={toast?.message ?? null} type={toast?.type ?? "success"} onDismiss={() => setToast(null)} />
    </div>
  );
}
