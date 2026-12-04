import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { loadServerConfig } from "@/lib/serverConfig";
import { telegramToken, telegramWebhookSecret, tg } from "@/lib/telegram/api";

// Everything that used to be a button after the setup: once the server has
// its key, saving the bot token (or just opening Settings) is enough.
//   - background jobs: the pg_cron task that wakes /api/cron/tick every
//     5 minutes (crm.scheduler_enable, block 092) -- SMS reminders, «thank
//     you for the payment», Telegram reports, the nightly backup;
//   - the Telegram bot: pointed at this site (setWebhook), unless it already
//     answers another address -- one bot has one webhook, and taking it from
//     another installation silently would break that one.
// Only from an https address: Supabase and Telegram cannot reach a local one.

export type AutomationResult = { scheduler: string | null; webhook: string | null };

export function siteOrigin(request: Request): string {
  const own = process.env.APP_URL?.trim();
  return (own || new URL(request.url).origin).replace(/\/+$/, "");
}

export async function ensureAutomation(supabase: ServiceClient, origin: string): Promise<AutomationResult> {
  const out: AutomationResult = { scheduler: null, webhook: null };
  if (!origin.startsWith("https://")) return out;

  const sched = await supabase.rpc("scheduler_status");
  const s = (sched.data ?? {}) as { job?: boolean | null };
  if (!sched.error && s.job !== true) {
    const { data, error } = await supabase.rpc("scheduler_enable", { p_url: origin });
    const failed = error?.message ?? ((data ?? {}) as { error?: string | null }).error ?? null;
    out.scheduler = failed ? `error: ${failed}` : "enabled";
    if (!failed) await loadServerConfig(supabase);
  }

  if (telegramToken()) {
    const url = `${origin}/api/telegram/webhook`;
    const info = await tg<{ url: string }>("getWebhookInfo");
    if (info.ok && !info.result.url) {
      const r = await tg("setWebhook", {
        url,
        secret_token: await telegramWebhookSecret(),
        allowed_updates: ["message", "my_chat_member"],
        drop_pending_updates: true,
      });
      out.webhook = r.ok ? "connected" : `error: ${r.description}`;
      const me = await tg<{ username: string }>("getMe");
      if (me.ok) await supabase.from("settings").update({ tg_bot_username: me.result.username }).eq("id", true);
    }
  }
  return out;
}
