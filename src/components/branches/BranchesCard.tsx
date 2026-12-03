"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import type { Branch } from "@/lib/branches/useBranches";

const FIELD =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

type DbError = { code?: string; hint?: string | null; message: string } | null;

// Settings -> Компания -> Филиалы: add, rename, delete (block 094).
export function BranchesCard({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t } = useLocale();
  const s = t.branches;
  const confirm = useConfirm();
  const [list, setList] = useState<Branch[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data, error } = await createClient().schema("crm").from("branches").select("id, name").order("name");
      if (!alive) return;
      if (error) setUnavailable(true);
      else setList((data ?? []) as Branch[]);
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
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--ink-1)]">{b.name}</span>
                  <button type="button" onClick={() => setEditing({ id: b.id, name: b.name })} className="btn btn-light btn-xs">
                    {s.rename}
                  </button>
                  <button type="button" disabled={busy} onClick={() => void remove(b)} className="btn btn-danger-soft btn-xs">
                    {s.delete}
                  </button>
                </>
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
