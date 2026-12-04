"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { Modal } from "@/components/Modal";
import { CURRENCIES, type Currency } from "@/lib/currency";
import { LEASE_KINDS, todayIso, type Lease, type LeaseKind } from "@/lib/leases/types";

const FIELD =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

function Labeled({ label, hint, children, className = "" }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1.5 ${className}`}>
      <span className="text-sm font-medium text-[var(--ink-2)]">{label}</span>
      {children}
      {hint && <span className="text-xs text-[var(--ink-4)]">{hint}</span>}
    </label>
  );
}

type Option = { id: string; name: string };

// A lease the company takes (block 096): new or edited. The database makes
// the monthly schedule itself from the term, the rent and the pay day.
export function LeaseForm({
  lease,
  onClose,
  onSaved,
}: {
  lease: Lease | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useLocale();
  const s = t.leases;
  const [clients, setClients] = useState<Option[]>([]);
  const [buildings, setBuildings] = useState<Option[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [v, setV] = useState({
    title: lease?.title ?? "",
    kind: (lease?.kind ?? "relocation") as LeaseKind,
    landlord: lease?.landlord ?? "",
    landlord_phone: lease?.landlord_phone ?? "",
    address: lease?.address ?? "",
    client_id: lease?.client_id ?? "",
    building_id: lease?.building_id ?? "",
    monthly_amount: lease ? String(lease.monthly_amount) : "",
    currency: (lease?.currency ?? "TJS") as Currency,
    start_date: lease?.start_date ?? todayIso(),
    end_date: lease?.end_date ?? "",
    pay_day: String(lease?.pay_day ?? 1),
    deposit: lease?.deposit != null ? String(lease.deposit) : "",
    ended_on: lease?.ended_on ?? "",
    notes: lease?.notes ?? "",
  });
  const set = <K extends keyof typeof v>(k: K, value: (typeof v)[K]) => setV((p) => ({ ...p, [k]: value }));

  useEffect(() => {
    const supabase = createClient().schema("crm");
    void Promise.all([
      supabase.from("clients").select("id, name").order("name").limit(2000),
      supabase.from("buildings").select("id, name").order("name"),
    ]).then(([c, b]) => {
      setClients((c.data ?? []) as Option[]);
      setBuildings((b.data ?? []) as Option[]);
    });
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const amount = Number(v.monthly_amount.replace(",", "."));
    if (!v.title.trim() || !v.landlord.trim() || !(amount > 0)) {
      setError(t.common.error);
      return;
    }
    const row = {
      title: v.title.trim(),
      kind: v.kind,
      landlord: v.landlord.trim(),
      landlord_phone: v.landlord_phone.trim() || null,
      address: v.address.trim() || null,
      client_id: v.client_id || null,
      building_id: v.building_id || null,
      monthly_amount: amount,
      currency: v.currency,
      start_date: v.start_date,
      end_date: v.end_date || null,
      pay_day: Math.min(31, Math.max(1, Number(v.pay_day) || 1)),
      deposit: v.deposit ? Number(v.deposit.replace(",", ".")) : null,
      ended_on: v.ended_on || null,
      notes: v.notes.trim() || null,
    };
    setBusy(true);
    const table = createClient().schema("crm").from("leases");
    const { error: dbError } = lease ? await table.update(row).eq("id", lease.id) : await table.insert(row);
    setBusy(false);
    if (dbError) {
      setError(dbError.message);
      return;
    }
    onSaved();
  };

  return (
    <Modal title={s.formTitle} onClose={onClose} size="lg" guardClose>
      <form onSubmit={save} className="flex flex-col gap-4">
        <Labeled label={s.title}>
          <input value={v.title} onChange={(e) => set("title", e.target.value)} placeholder={s.titlePlaceholder} className={FIELD} required />
        </Labeled>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Labeled label={s.kind}>
            <select value={v.kind} onChange={(e) => set("kind", e.target.value as LeaseKind)} className={FIELD}>
              {LEASE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {s.kinds[k]}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label={s.address}>
            <input value={v.address} onChange={(e) => set("address", e.target.value)} className={FIELD} />
          </Labeled>
          <Labeled label={s.landlord}>
            <input value={v.landlord} onChange={(e) => set("landlord", e.target.value)} className={FIELD} required />
          </Labeled>
          <Labeled label={s.landlordPhone}>
            <input type="tel" value={v.landlord_phone} onChange={(e) => set("landlord_phone", e.target.value)} className={FIELD} />
          </Labeled>
          <Labeled label={s.client}>
            <select value={v.client_id} onChange={(e) => set("client_id", e.target.value)} className={FIELD}>
              <option value="">{s.noClient}</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label={s.building}>
            <select value={v.building_id} onChange={(e) => set("building_id", e.target.value)} className={FIELD}>
              <option value="">{s.noBuilding}</option>
              {buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Labeled>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <Labeled label={s.monthly}>
              <input
                inputMode="decimal"
                value={v.monthly_amount}
                onChange={(e) => set("monthly_amount", e.target.value)}
                className={FIELD}
                required
              />
            </Labeled>
            <Labeled label={s.currency}>
              <select value={v.currency} onChange={(e) => set("currency", e.target.value as Currency)} className={FIELD}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Labeled>
          </div>
          <Labeled label={s.payDay}>
            <input type="number" min={1} max={31} value={v.pay_day} onChange={(e) => set("pay_day", e.target.value)} className={FIELD} />
          </Labeled>
          <Labeled label={s.start}>
            <input type="date" value={v.start_date} onChange={(e) => set("start_date", e.target.value)} className={FIELD} required />
          </Labeled>
          <Labeled label={s.end} hint={s.endHint}>
            <input type="date" value={v.end_date} onChange={(e) => set("end_date", e.target.value)} className={FIELD} />
          </Labeled>
          <Labeled label={s.deposit}>
            <input inputMode="decimal" value={v.deposit} onChange={(e) => set("deposit", e.target.value)} className={FIELD} />
          </Labeled>
          {lease && (
            <Labeled label={s.endedOn} hint={s.endedOnHint}>
              <input type="date" value={v.ended_on} onChange={(e) => set("ended_on", e.target.value)} className={FIELD} />
            </Labeled>
          )}
        </div>
        <Labeled label={s.notes}>
          <textarea
            value={v.notes}
            onChange={(e) => set("notes", e.target.value)}
            rows={2}
            className="rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 py-2 text-sm text-[var(--ink-1)]"
          />
        </Labeled>
        {error && <p className="text-sm text-[var(--danger,#dc2626)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-light btn-md">
            {s.cancel}
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary btn-md">
            {s.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}
