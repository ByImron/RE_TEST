"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useSettings } from "@/lib/settings/SettingsProvider";
import { forgetCompanyProfiles } from "@/lib/settings/companyProfile";
import { FileUploadField } from "@/components/FileUploadField";

// A branch's own legal entity (block 095): a subsidiary with its own name,
// logo, director, city, address, bank details and SMS sender.
export type BranchEntity = {
  own_company: boolean;
  company_name: string | null;
  company_director: string | null;
  company_address: string | null;
  company_city: string | null;
  company_bank_details: string | null;
  company_logo_url: string | null;
  sms_sender_name: string | null;
};

export const BRANCH_ENTITY_COLUMNS =
  "own_company, company_name, company_director, company_address, company_city, company_bank_details, company_logo_url, sms_sender_name";

type TextKey = Exclude<keyof BranchEntity, "own_company">;

const FIELD =
  "h-10 w-full rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 text-sm text-[var(--ink-1)] transition-colors";

function Labeled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-[var(--ink-2)]">{label}</span>
      {children}
      {hint && <span className="text-xs text-[var(--ink-4)]">{hint}</span>}
    </label>
  );
}

export function BranchEntityForm({
  branchId,
  initial,
  onDone,
  onMessage,
}: {
  branchId: string;
  initial: BranchEntity;
  onDone: () => void;
  onMessage: (text: string, ok: boolean) => void;
}) {
  const { t } = useLocale();
  const s = t.branches;
  const c = t.settings.company;
  const { refresh } = useSettings();
  const [own, setOwn] = useState(initial.own_company);
  const [v, setV] = useState<Record<TextKey, string>>(() => ({
    company_name: initial.company_name ?? "",
    company_director: initial.company_director ?? "",
    company_address: initial.company_address ?? "",
    company_city: initial.company_city ?? "",
    company_bank_details: initial.company_bank_details ?? "",
    company_logo_url: initial.company_logo_url ?? "",
    sms_sender_name: initial.sms_sender_name ?? "",
  }));
  const [busy, setBusy] = useState(false);
  const set = (k: TextKey) => (value: string) => setV((p) => ({ ...p, [k]: value }));

  const save = async () => {
    setBusy(true);
    const row: Partial<BranchEntity> = { own_company: own };
    for (const k of Object.keys(v) as TextKey[]) row[k] = v[k].trim() || null;
    const { data, error } = await createClient()
      .schema("crm")
      .from("branches")
      .update(row)
      .eq("id", branchId)
      .select("id");
    setBusy(false);
    if (error || !data?.length) {
      onMessage(error?.message ?? s.entityAdminOnly, false);
      return;
    }
    // Documents and the site's logo read the new requisites from now on.
    forgetCompanyProfiles();
    void refresh();
    onMessage(s.entitySaved, true);
    onDone();
  };

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-[var(--border-c2)] bg-[var(--surface-2)] p-4">
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={own}
          onChange={(e) => setOwn(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0"
        />
        <span className="text-sm font-medium text-[var(--ink-1)]">{s.entityToggle}</span>
      </label>
      <p className="text-xs text-[var(--ink-4)]">{own ? s.entityHint : s.entityOffHint}</p>

      {own && (
        <>
          <FileUploadField
            label={c.logo}
            value={v.company_logo_url}
            onChange={set("company_logo_url")}
            folder="company-logo"
            uploadLabel={t.objects.form.upload}
            uploadingLabel={t.objects.form.uploading}
          />
          <Labeled label={c.name}>
            <input value={v.company_name} onChange={(e) => set("company_name")(e.target.value)} className={FIELD} />
          </Labeled>
          <Labeled label={c.director} hint={c.directorHint}>
            <input value={v.company_director} onChange={(e) => set("company_director")(e.target.value)} className={FIELD} />
          </Labeled>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Labeled label={c.city} hint={c.cityPlaceholder}>
              <input value={v.company_city} onChange={(e) => set("company_city")(e.target.value)} className={FIELD} />
            </Labeled>
            <Labeled label={c.address}>
              <input value={v.company_address} onChange={(e) => set("company_address")(e.target.value)} className={FIELD} />
            </Labeled>
          </div>
          <Labeled label={c.bankDetails}>
            <textarea
              value={v.company_bank_details}
              onChange={(e) => set("company_bank_details")(e.target.value)}
              placeholder={c.bankDetailsPlaceholder}
              rows={3}
              className="rounded-lg border border-[var(--field-border)] bg-[var(--field-bg)] px-3 py-2 text-sm text-[var(--ink-1)] transition-colors"
            />
          </Labeled>
          <Labeled label={s.smsSender} hint={s.smsSenderHint}>
            <input
              value={v.sms_sender_name}
              onChange={(e) => set("sms_sender_name")(e.target.value)}
              className={FIELD}
            />
          </Labeled>
        </>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void save()} className="btn btn-primary btn-sm">
          {s.save}
        </button>
        <button type="button" onClick={onDone} className="btn btn-light btn-sm">
          {s.cancel}
        </button>
      </div>
    </div>
  );
}
