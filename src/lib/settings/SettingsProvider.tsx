"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/isConfigured";
import type { Settings } from "./types";
import { readCompanyProfile, withCompany } from "./companyFields";

const DEFAULT_SETTINGS: Settings = {
  id: true,
  // Not fetched by this provider (see below) -- only the Settings page reads
  // the real value, so the app-wide default is enough here.
  sms_provider: "Payom.tj",
  sms_sender_name: null,
  sms_reminder_days: 3,
  sms_payment_template: null,
  sms_due_today_template: null,
  sms_task_template: null,
  sms_enabled: false,
  sms_last_run_at: null,
  sms_last_result: null,
  company_name: null,
  company_director: null,
  company_address: null,
  company_city: null,
  company_bank_details: null,
  company_logo_url: null,
  hero_theme: null,
  hero_pattern: null,
  hidden_nav: [],
  updated_at: new Date(0).toISOString(),
};

type SettingsContextValue = {
  settings: Settings;
  loading: boolean;
  refresh: () => Promise<void>;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!isSupabaseConfigured()) {
      setLoading(false);
      return;
    }
    const supabase = createClient();
    // This provider is mounted for every signed-in user regardless of role
    // (it's what puts the company name/logo in the sidebar and the bank
    // details on a printed contract), so it selects only what screens need.
    // The SMS gateway key is not in this table at all any more: it lives in
    // crm.settings_secrets (block 090), which only an admin can read.
    const { data, error } = await supabase
      .schema("crm")
      .from("settings")
      .select(
        "id, sms_sender_name, sms_reminder_days, sms_payment_template, sms_due_today_template, sms_task_template, company_name, company_director, company_address, company_city, company_bank_details, company_logo_url, hero_theme, hero_pattern, hidden_nav, updated_at"
      )
      .maybeSingle();
    let next: Settings | null = null;
    // Nobody signed in (the login page, a client's cabinet): since block 097
    // the database refuses every crm table to an anonymous visitor outright
    // (permission denied, 42501) instead of answering with no rows -- the
    // same "you get the public branding only" case as below, not a failure.
    const anonymous = error?.code === "42501";
    if (data) {
      next = { ...DEFAULT_SETTINGS, ...data } as Settings;
    } else if (!error || anonymous) {
      // No row and no error: row-level security shows this person no settings
      // (a buyer who only enters their own expenses is not given the settings
      // table). They still get the company's
      // name, logo and theme, from the same small public function the login
      // page uses.
      const branding = await supabase.schema("crm").rpc("public_branding");
      const row = Array.isArray(branding.data) ? branding.data[0] : branding.data;
      if (row) next = { ...DEFAULT_SETTINGS, ...row } as Settings;
    } else {
      // A failed fetch here used to fall back to blank defaults silently,
      // which read as "the company data I saved just isn't shown anywhere"
      // (no logo in the sidebar, dashes on printed contracts). If the
      // explicit column list is what failed (e.g. this database is missing
      // a column from a not-yet-applied migration), retry with * and strip
      // the credential client-side (a database without block 090 still has
      // the SMS key as a settings column) -- degraded but correct branding
      // beats silently blank documents.
      console.error("settings fetch failed:", error.message);
      const fallback = await supabase.schema("crm").from("settings").select("*").maybeSingle();
      if (fallback.data) {
        const row = { ...fallback.data };
        delete (row as Record<string, unknown>).sms_api_key;
        next = { ...DEFAULT_SETTINGS, ...row } as Settings;
      } else if (fallback.error) {
        console.error("settings fallback fetch failed:", fallback.error.message);
      }
    }
    if (next) {
      // A subsidiary (branch with its own legal entity, block 095): its staff,
      // and an admin who picked it in the header, see its name and logo on the
      // site. An error (database without block 095) keeps the company as is.
      const mine = await supabase.schema("crm").rpc("my_company");
      const company = mine.error ? null : readCompanyProfile(mine.data);
      setSettings(company?.own ? withCompany(next, company) : next);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
    // The first fetch can race session hydration right after login (an
    // unauthenticated request gets nothing back under RLS and the provider
    // would sit on blank defaults until a full reload) -- refetch whenever
    // auth lands in a signed-in state.
    const supabase = isSupabaseConfigured() ? createClient() : null;
    if (!supabase) return;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") refresh();
    });
    return () => subscription.unsubscribe();
  }, [refresh]);

  // Memoised for the same reason as LocaleProvider: it wraps the whole app.
  const value = useMemo(
    () => ({ settings, loading, refresh }),
    [settings, loading, refresh]
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within SettingsProvider");
  return ctx;
}
