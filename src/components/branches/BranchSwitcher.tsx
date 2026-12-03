"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useBranches } from "@/lib/branches/useBranches";

// Header: which branch the whole site shows. Admin and director (and anyone
// not tied to a branch) pick «Все филиалы» or one branch; someone tied to a
// branch just sees its name. The choice is kept in the database
// (profiles.view_branch_id), so every screen and report follows it -- after
// a change the page reloads to read everything again.
export function BranchSwitcher() {
  const { t } = useLocale();
  const { info } = useBranches();
  const [busy, setBusy] = useState(false);

  if (!info || info.branches.length === 0) return null;
  const current = info.branches.find((b) => b.id === info.current) ?? null;

  if (info.fixed) {
    return (
      <span
        title={t.branches.field}
        className="max-w-[8rem] truncate rounded-full border border-[var(--border-c)] px-3 py-1.5 text-sm font-medium text-[var(--ink-2)] sm:max-w-[12rem]"
      >
        {current?.name ?? t.branches.field}
      </span>
    );
  }

  const change = async (id: string) => {
    setBusy(true);
    const { error } = await createClient()
      .schema("crm")
      .rpc("set_view_branch", { p_branch: id || null });
    if (error) {
      setBusy(false);
      window.alert(error.message);
      return;
    }
    window.location.reload();
  };

  return (
    <select
      value={info.current ?? ""}
      disabled={busy}
      onChange={(e) => void change(e.target.value)}
      title={t.branches.switchTitle}
      aria-label={t.branches.switchTitle}
      className="h-9 max-w-[8rem] truncate rounded-full border border-[var(--border-c)] bg-[var(--surface-1)] px-3 text-sm font-medium text-[var(--ink-2)] sm:max-w-[12rem]"
    >
      <option value="">{t.branches.all}</option>
      {info.branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </select>
  );
}
