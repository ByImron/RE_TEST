import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { processPaidSmsQueue } from "@/lib/sms/paidSms";
import { companyNow, sendBackupStatus, sendReports } from "@/lib/telegram/send";
import { telegramToken } from "@/lib/telegram/api";
import { describeRun, runBackup } from "@/lib/backup/run";
import { recordRun, sendPaymentReminders } from "@/lib/sms/sendPaymentReminders";
import { sendTaskReminders } from "@/lib/sms/sendTaskReminders";

// Один вызов планировщика (раз в 5 минут, блоки 089/092, кнопка «Включить
// фоновые задачи» в Настройки -> Подключения):
//   1. SMS «спасибо за оплату», которые созрели;
//   2. SMS-напоминания о платежах и задачах -- раз в день после 10:00
//      (если рассылка включена; раньше -- только Vercel Cron);
//   3. утренний отчёт в Telegram -- после tg_morning_time;
//   4. итоги дня -- после tg_evening_time;
//   5. ночной бэкап -- после backup_time.
// Время -- по часовому поясу компании (Настройки). Каждая задача делается
// не больше раза в день (crm.job_claim), даже если вызовы пришли
// одновременно. Пропущенный запуск догоняется, но не бесконечно: отчёт --
// в пределах 3 часов (утренний отчёт в 15:00 уже не нужен), бэкап -- в
// пределах 20 часов.

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.slice(0, 5).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

export function dueNow(now: string, at: string, windowMinutes: number): boolean {
  const diff = minutes(now) - minutes(at);
  return diff >= 0 && diff <= windowMinutes;
}

// Ежедневные напоминания: в 10:00 по времени компании (как прежний Vercel
// Cron «0 5 * * *» UTC для Душанбе).
const REMINDERS_AT = "10:00";

type Settings = {
  sms_enabled: boolean | null;
  tg_morning_time: string | null;
  tg_evening_time: string | null;
  backup_enabled: boolean | null;
  backup_time: string | null;
};

export type TickResult = { at: string; today: string; steps: string[] };

async function once(
  supabase: ServiceClient,
  job: string,
  day: string,
  work: () => Promise<{ ok: boolean; summary: string }>
): Promise<string | null> {
  const { data: claimed, error } = await supabase.rpc("job_claim", { p_job: job, p_day: day });
  if (error) return `${job}: ${error.message}`;
  if (!claimed) return null;
  let ok = false;
  let summary = "";
  try {
    const r = await work();
    ok = r.ok;
    summary = r.summary;
  } catch (err) {
    summary = err instanceof Error ? err.message : String(err);
  }
  await supabase.rpc("job_finish", { p_job: job, p_ok: ok, p_result: summary });
  return summary;
}

export async function runTick(supabase: ServiceClient): Promise<TickResult> {
  const steps: string[] = [];
  const now = await companyNow(supabase);

  const sms = await processPaidSmsQueue(supabase);
  if (sms.sent || sms.failed || sms.retried || sms.skipped) steps.push(sms.summary);

  const { data } = await supabase
    .from("settings")
    .select("tg_morning_time, tg_evening_time, backup_enabled, backup_time, sms_enabled")
    .maybeSingle();
  const s = (data ?? {}) as Settings;

  // Open-ended leases we pay for (block 096): next months appear by
  // themselves, once a day. A database without block 096 just answers an error.
  await once(supabase, "leases_extend", now.today, async () => {
    const { data, error } = await supabase.rpc("leases_extend");
    return error ? { ok: false, summary: error.message } : { ok: true, summary: `аренда: ${data ?? 0}` };
  });

  // Client cabinet (block 097): spent SMS codes and ended sessions go away.
  await once(supabase, "portal_cleanup", now.today, async () => {
    const { error } = await supabase.rpc("portal_cleanup");
    return error ? { ok: false, summary: error.message } : { ok: true, summary: "кабинет: очищено" };
  });

  if (s.sms_enabled && dueNow(now.time, REMINDERS_AT, 12 * 60)) {
    const r = await once(supabase, "sms_reminders", now.today, async () => {
      const pay = await sendPaymentReminders(supabase);
      await recordRun(supabase, pay);
      const tasks = await sendTaskReminders(supabase);
      return { ok: pay.ok && tasks.ok, summary: [pay.summary, tasks.summary].filter(Boolean).join("; ") };
    });
    if (r) steps.push(r);
  }

  if (telegramToken()) {
    for (const kind of ["morning", "evening"] as const) {
      const at = (kind === "morning" ? s.tg_morning_time : s.tg_evening_time) ?? (kind === "morning" ? "08:00" : "19:00");
      if (!dueNow(now.time, at, 180)) continue;
      const r = await once(supabase, `tg_${kind}`, now.today, async () => {
        const run = await sendReports(supabase, kind, { today: now.today });
        return { ok: run.failed === 0, summary: run.summary };
      });
      if (r) steps.push(r);
    }
  }

  if (s.backup_enabled && dueNow(now.time, s.backup_time ?? "02:00", 20 * 60)) {
    const r = await once(supabase, "backup", now.today, async () => {
      const run = await runBackup(supabase, { folder: "nightly", mail: true, cleanup: true });
      const tgRun = await sendBackupStatus(supabase, run).catch((e: unknown) => ({
        summary: `Telegram: ${e instanceof Error ? e.message : String(e)}`,
      }));
      const summary = describeRun(run) + (tgRun.summary ? `; ${tgRun.summary}` : "");
      // Письмо не ушло -- задача помечается неудачной, хотя копия в хранилище есть.
      return { ok: run.ok && typeof run.mail === "string", summary };
    });
    if (r) steps.push(r);
  }

  await supabase.rpc("job_heartbeat", {
    p_job: "tick",
    p_result: steps.length ? steps.join(" | ") : "нечего делать",
  });
  return { at: `${now.today} ${now.time} (${now.time_zone})`, today: now.today, steps };
}
