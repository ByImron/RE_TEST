"use client";

import { useState } from "react";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { PageTitle } from "@/components/PageTitle";
import { Toast } from "@/components/Toast";
import { ShieldIcon } from "@/components/icons";
import { SettingsCard } from "@/components/settings/SettingsParts";
import { ChangePasswordCard } from "@/components/ChangePasswordCard";
import { TwoFactorCard } from "@/components/security/TwoFactorCard";

// Every employee's own security: change the password the administrator gave
// them, turn on (or, when the role allows, off) sign-in with a code.
export default function SecurityPage() {
  const { t } = useLocale();
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);
  const onMessage = (message: string, ok: boolean) => setToast({ message, type: ok ? "success" : "error" });

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <div className="flex flex-col gap-1">
        <PageTitle>{t.security.pageTitle}</PageTitle>
        <p className="text-sm text-[var(--ink-4)]">{t.security.pageHint}</p>
      </div>
      <SettingsCard title={t.security.cardTitle} hint={t.security.cardHint} icon={<ShieldIcon />}>
        <TwoFactorCard onMessage={onMessage} />
      </SettingsCard>
      <SettingsCard title={t.password.title} hint={t.password.hint} icon={<ShieldIcon />}>
        <ChangePasswordCard bare />
      </SettingsCard>
      <Toast message={toast?.message ?? null} type={toast?.type ?? "success"} onDismiss={() => setToast(null)} />
    </div>
  );
}
