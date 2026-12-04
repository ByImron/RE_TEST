import type { Currency } from "@/lib/currency";

// What the company rents itself (block 096): crm.leases + its monthly
// schedule crm.lease_payments.

export const LEASE_KINDS = ["relocation", "shop", "office", "warehouse", "other"] as const;
export type LeaseKind = (typeof LEASE_KINDS)[number];

export type Lease = {
  id: string;
  title: string;
  kind: LeaseKind;
  landlord: string;
  landlord_phone: string | null;
  address: string | null;
  client_id: string | null;
  building_id: string | null;
  branch_id: string | null;
  monthly_amount: number;
  currency: Currency;
  start_date: string;
  end_date: string | null;
  pay_day: number;
  deposit: number | null;
  ended_on: string | null;
  notes: string | null;
  client?: { name: string } | null;
  building?: { name: string } | null;
};

export type LeaseInput = Omit<Lease, "id" | "branch_id" | "client" | "building">;

export type LeasePayment = {
  id: string;
  lease_id: string;
  period: string;
  due_date: string;
  amount: number;
  paid_on: string | null;
  finance_entry_id: string | null;
  note: string | null;
};

// "2026-12-01" -> "12.2026"
export function monthLabel(period: string): string {
  const [y, m] = period.slice(0, 10).split("-");
  return `${m}.${y}`;
}

// "2026-12-05" -> "05.12.2026"
export function dayLabel(date: string | null | undefined): string {
  if (!date) return "—";
  const [y, m, d] = date.slice(0, 10).split("-");
  return `${d}.${m}.${y}`;
}

// Today in the browser as YYYY-MM-DD (local date, not UTC).
export function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Sums per currency: { TJS: 1200, USD: 50 }.
export function sumByCurrency<T>(rows: T[], currency: (r: T) => Currency, amount: (r: T) => number) {
  const out: Partial<Record<Currency, number>> = {};
  for (const r of rows) out[currency(r)] = (out[currency(r)] ?? 0) + amount(r);
  return out;
}
