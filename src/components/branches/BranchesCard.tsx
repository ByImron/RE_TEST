"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import type { Branch } from "@/lib/branches/useBranches";
import { BranchEntityForm, BRANCH_ENTITY_COLUMNS, type BranchEntity } from "./BranchEntityForm";

type Row = Branch & Partial<BranchEntity>;

const FIELD =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

type DbError = { code?: string; hint?: string | null; message: string } | null;

// Settings -> Компания -> Филиалы: add, rename, delete (block 094), and a
// branch's own legal entity -- a subsidiary with its own requisites (095).
export function BranchesCard({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t } = useLocale();
  const s = t.branches;
  const confirm = useConfirm();
  const [list, setList] = useState<Row[] | null>(null);
  // false: a database without block 095 -- no own legal entity yet.
  const [entityReady, setEntityReady] = useState(true);
  const [entityFor, setEntityFor] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const branches = createClient().schema("crm").from("branches");
      const withEntity = await branches.select(`id, name, ${BRANCH_ENTITY_COLUMNS}`).order("name");
      const full = !withEntity.error;
      const res = full ? withEntity : await branches.select("id, name").order("name");
      if (!alive) return;
      if (res.error) setUnavailable(true);
      else {
        setEntityReady(full);
        setList((res.data ?? []) as unknown as Row[]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [version]);

  const explain = (error: DbError) =>
    error?.code === "23505"
      ? s.duplicate
      : error?.hint === "branch_has_staff"
        ? s.hasStaff
        : error?.hint === "branch_has_money" || error?.code === "23503"
          ? s.hasMoney
          : (error?.message ?? t.common.error);

  const finish = (error: DbError, okText: string) => {
    setBusy(false);
    if (error) {
      onMessage(explain(error), false);
      return false;
    }
    onMessage(okText, true);
    setVersion((v) => v + 1);
    return true;
  };

  const add = async () => {
    const value = name.trim();
    if (!value) return;
    setBusy(true);
    const { error } = await createClient().schema("crm").from("branches").insert({ name: value });
    if (finish(error, s.added)) setName("");
  };

  const rename = async () => {
    if (!editing || !editing.name.trim()) return;
    setBusy(true);
    const { error } = await createClient()
      .schema("crm")
      .from("branches")
      .update({ name: editing.name.trim() })
      .eq("id", editing.id);
    if (finish(error, s.saved)) setEditing(null);
  };

  const remove = async (b: Branch) => {
    if (!(await confirm(s.deleteConfirm.replace("{name}", b.name), { danger: true }))) return;
    setBusy(true);
    const { error } = await createClient().schema("crm").from("branches").delete().eq("id", b.id);
    finish(error, s.deleted);
  };

  if (unavailable) return <p className="text-sm text-[var(--wash-amber-ink)]">{s.dbBehind}</p>;
  if (!list) return <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>;

  return (
    <div className="flex flex-col gap-3">
      {list.length === 0 ? (
        <p className="text-sm text-[var(--ink-4)]">{s.empty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--border-c2)] rounded-lg border border-[var(--border-c)]">
          {list.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              {editing?.id === b.id ? (
                <>
                  <input
                    autoFocus
                    value={editing.name}
                    onChange={(e) => setEditing({ id: b.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void rename();
                      if (e.key === "Escape") setEditing(null);
                    }}
                    className={`${FIELD} min-w-0 flex-1`}
                  />
                  <button type="button" disabled={busy} onClick={() => void rename()} className="btn btn-primary btn-sm">
                    {s.save}
                  </button>
                  <button type="button" onClick={() => setEditing(null)} className="btn btn-light btn-sm">
                    {s.cancel}
                  </button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--ink-1)]">
                    {b.name}
                    {b.own_company && (
                      <span className="ml-2 rounded-full bg-[var(--wash-amber)] px-2 py-0.5 text-[11px] font-medium text-[var(--wash-amber-ink)]">
                        {s.entityOwn}
                      </span>
                    )}
                  </span>
                  {entityReady && (
                    <button
                      type="button"
                      onClick={() => setEntityFor(entityFor === b.id ? null : b.id)}
                      className="btn btn-light btn-xs"
                    >
                      {s.entity}
                    </button>
                  )}
                  <button type="button" onClick={() => setEditing({ id: b.id, name: b.name })} className="btn btn-light btn-xs">
                    {s.rename}
                  </button>
                  <button type="button" disabled={busy} onClick={() => void remove(b)} className="btn btn-danger-soft btn-xs">
                    {s.delete}
                  </button>
                </>
              )}
              {entityReady && entityFor === b.id && (
                <div className="basis-full pt-1">
                  <BranchEntityForm
                    branchId={b.id}
                    initial={{
                      own_company: b.own_company ?? false,
                      company_name: b.company_name ?? null,
                      company_director: b.company_director ?? null,
                      company_address: b.company_address ?? null,
                      company_city: b.company_city ?? null,
                      company_bank_details: b.company_bank_details ?? null,
                      company_logo_url: b.company_logo_url ?? null,
                      sms_sender_name: b.sms_sender_name ?? null,
                    }}
                    onMessage={onMessage}
                    onDone={() => {
                      setEntityFor(null);
                      setVersion((x) => x + 1);
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
        className="flex flex-wrap gap-2"
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={s.newPlaceholder}
          className={`${FIELD} min-w-48 flex-1`}
        />
        <button type="submit" disabled={busy || !name.trim()} className="btn btn-primary btn-md">
          {s.add}
        </button>
      </form>
    </div>
  );
}
