"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { Modal } from "@/components/Modal";
import { describeFundsError } from "@/lib/finance/errors";
import { monthLabel, todayIso, type Lease, type LeasePayment } from "@/lib/leases/types";

const FIELD =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

// «Оплатить» one month of a lease (crm.lease_pay, block 096): the expense
// goes into the till under «Аренда» together with the mark in the schedule --
// or, for a month paid before the program, just the mark.
export function LeasePayModal({
  lease,
  payment,
  onClose,
  onPaid,
}: {
  lease: Lease;
  payment: LeasePayment;
  onClose: () => void;
  onPaid: (fromTill: boolean) => void;
}) {
  const { t } = useLocale();
  const s = t.leases;
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState(String(payment.amount));
  const [fromTill, setFromTill] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pay = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = Number(amount.replace(",", "."));
    if (!(value > 0)) {
      setError(t.common.error);
      return;
    }
    setBusy(true);
    setError(null);
    const { error: dbError } = await createClient().schema("crm").rpc("lease_pay", {
      p_payment: payment.id,
      p_paid_on: date,
      p_amount: value,
      p_from_till: fromTill,
      p_note: note.trim() || null,
    });
    setBusy(false);
    if (dbError) {
      setError(describeFundsError(dbError as { hint?: string | null; details?: string | null }, t.finance.funds) ?? dbError.message);
      return;
    }
    onPaid(fromTill);
  };

  return (
    <Modal title={s.payTitle.replace("{month}", monthLabel(payment.period))} onClose={onClose}>
      <form onSubmit={pay} className="flex flex-col gap-4">
        <p className="text-sm text-[var(--ink-3)]">
          {lease.title} · {lease.landlord}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-[var(--ink-2)]">{s.payDate}</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={FIELD} required />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-[var(--ink-2)]">
              {s.payAmount}, {lease.currency}
            </span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={FIELD} required />
          </label>
        </div>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" checked={fromTill} onChange={(e) => setFromTill(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium text-[var(--ink-1)]">{s.fromTill}</span>
            <span className="text-xs text-[var(--ink-4)]">{s.fromTillHint}</span>
          </span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-[var(--ink-2)]">{s.payNote}</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
        </label>
        {error && <p className="text-sm text-[var(--danger,#dc2626)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-light btn-md">
            {s.cancel}
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary btn-md">
            {s.pay}
          </button>
        </div>
      </form>
    </Modal>
  );
}
