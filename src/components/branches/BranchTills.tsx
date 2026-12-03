"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { Money } from "@/components/finance/FinanceParts";
import type { Currency } from "@/lib/currency";

type Row = { branch_id: string | null; name: string | null; currency: Currency; value: number; on_hand: number };

const CARD = "rounded-2xl border border-[var(--border-c)] bg-[var(--surface-1)] shadow-sm";

// Finance: the till of every branch (crm.finance_cash_by_branch, block 094).
// Shown only when the company has branches; with one branch chosen in the
// header it is just that branch's line. `version` re-reads after a booking.
export function BranchTills({ version }: { version: number }) {
  const { t } = useLocale();
  const s = t.branches;
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data, error } = await createClient().schema("crm").rpc("finance_cash_by_branch");
      if (alive) setRows(error ? [] : ((data ?? []) as Row[]));
    })();
    return () => {
      alive = false;
    };
  }, [version]);

  if (!rows.some((r) => r.branch_id)) return null;

  return (
    <section className={`${CARD} overflow-hidden`}>
      <div className="border-b border-[var(--border-c2)] px-5 py-4">
        <h2 className="text-base font-semibold text-[var(--ink-1)]">{s.tillsTitle}</h2>
        <p className="mt-0.5 text-xs text-[var(--ink-4)]">{s.tillsHint}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] border-collapse text-left text-sm">
          <thead className="text-[var(--ink-4)]">
            <tr>
              <th className="px-5 py-2.5 font-medium">{s.field}</th>
              <th className="px-5 py-2.5 text-right font-medium">{s.inTill}</th>
              <th className="px-5 py-2.5 text-right font-medium">{s.onHand}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.branch_id ?? "-"}:${r.currency}`} className="border-t border-[var(--border-c2)]">
                <td className="px-5 py-2.5 font-medium text-[var(--ink-1)]">{r.name ?? s.head}</td>
                <td className="px-5 py-2.5 text-right">
                  <Money value={Number(r.value)} currency={r.currency} signed />
                </td>
                <td className="px-5 py-2.5 text-right text-[var(--ink-3)]">
                  <Money value={Number(r.on_hand)} currency={r.currency} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
