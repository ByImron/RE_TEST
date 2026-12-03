"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";

const ROLES = ["admin", "director", "accountant", "manager", "procurement"] as const;
type RoleId = (typeof ROLES)[number];

// Settings -> Доступ: for which roles the code from the phone is mandatory
// (crm.settings.mfa_required_roles, block 093). Default: admin, director,
// accountant. Takes effect at each person's next page load.
export function TwoFactorPolicy({ onMessage }: { onMessage: (text: string, ok: boolean) => void }) {
  const { t } = useLocale();
  const s = t.security;
  const label: Record<RoleId, string> = {
    admin: t.users.roleAdmin,
    director: t.users.roleDirector,
    accountant: t.users.roleAccountant,
    manager: t.users.roleManager,
    procurement: t.users.roleProcurement,
  };
  const [roles, setRoles] = useState<string[] | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    void (async () => {
      const { data, error } = await createClient()
        .schema("crm")
        .from("settings")
        .select("mfa_required_roles")
        .maybeSingle();
      if (error) {
        setUnavailable(true);
        return;
      }
      const list = ((data as { mfa_required_roles?: string[] } | null)?.mfa_required_roles ?? []) as string[];
      setRoles(list);
      setSaved(list);
    })();
  }, []);

  if (unavailable) return <p className="text-sm text-[var(--wash-amber-ink)]">{t.server.dbBehind}</p>;
  if (!roles) return <p className="text-sm text-[var(--ink-5)]">{t.common.loading}</p>;

  const dirty = [...roles].sort().join() !== [...saved].sort().join();
  const save = async () => {
    setBusy(true);
    const { error } = await createClient()
      .schema("crm")
      .from("settings")
      .update({ mfa_required_roles: roles })
      .eq("id", true)
      .select("id");
    setBusy(false);
    if (error) {
      onMessage(error.message, false);
      return;
    }
    setSaved(roles);
    onMessage(s.policySaved, true);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {ROLES.map((r) => {
          const on = roles.includes(r);
          return (
            <label
              key={r}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                on ? "border-[var(--ink-1)] bg-[var(--hover-c)] text-[var(--ink-1)]" : "border-[var(--border-c)] text-[var(--ink-3)]"
              }`}
            >
              <input
                type="checkbox"
                checked={on}
                onChange={() => setRoles(on ? roles.filter((x) => x !== r) : [...roles, r])}
              />
              {label[r]}
            </label>
          );
        })}
      </div>
      <button type="button" disabled={!dirty || busy} onClick={() => void save()} className="btn btn-primary btn-sm self-start">
        {busy ? t.common.loading : s.policySave}
      </button>
    </div>
  );
}
