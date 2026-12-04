"use client";

import { useLocale } from "@/lib/i18n/LocaleProvider";

// The server's own key is missing (SUPABASE_SERVICE_ROLE_KEY): every server
// feature answers with that sentence. Shown instead of the raw message as
// step-by-step help in the user's language.
export function isServiceKeyError(message: string | null | undefined): boolean {
  return !!message && message.includes("SUPABASE_SERVICE_ROLE_KEY") && message.includes("Не задана");
}

export function ServiceKeyNotice() {
  const { t } = useLocale();
  const s = t.server;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-[var(--wash-amber-border)] bg-[var(--wash-amber)] px-4 py-3 text-sm text-[var(--wash-amber-ink)]">
      <p className="font-semibold">{s.keyTitle}</p>
      <p>{s.keyText}</p>
      <ol className="ml-5 list-decimal space-y-1">
        {s.keySteps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="text-xs opacity-80">{s.keyOther}</p>
    </div>
  );
}

// A server error as the person should see it.
export function ServerError({ message }: { message: string }) {
  if (isServiceKeyError(message)) return <ServiceKeyNotice />;
  return <p className="text-sm text-[var(--danger,#dc2626)]">{message}</p>;
}
