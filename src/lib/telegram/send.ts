import type { ServiceClient } from "@/lib/supabase/serviceClient";
import { isChatGone, sendTelegram, telegramToken } from "@/lib/telegram/api";
import {
  formatBackupStatus,
  formatReport,
  type BackupOutcome,
  type Digest,
  type ReportKind,
  type TgLang,
} from "@/lib/telegram/report";

type Target = { chat_id: number; lang: TgLang; user_id: string; finance: boolean };

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function companyNow(supabase: ServiceClient): Promise<{ today: string; time: string; time_zone: string }> {
  const { data, error } = await supabase.rpc("company_now");
  if (error || !data) throw new Error(error?.message ?? "company_now: нет ответа");
  return data as { today: string; time: string; time_zone: string };
}

export async function loadDigest(supabase: ServiceClient, kind: ReportKind, today: string): Promise<Digest> {
  const flow = kind === "morning" ? addDays(today, -1) : today;
  const agenda = kind === "morning" ? today : addDays(today, 1);
  const { data, error } = await supabase.rpc("report_digest", { p_flow_day: flow, p_agenda_day: agenda });
  if (error || !data) throw new Error(error?.message ?? "report_digest: нет ответа");
  return data as Digest;
}

async function targets(supabase: ServiceClient, kind: "morning" | "evening" | "backup" | "any"): Promise<Target[]> {
  const { data, error } = await supabase.rpc("telegram_targets", { p_kind: kind });
  if (error) throw new Error(error.message);
  return (data ?? []) as Target[];
}

async function deliver(supabase: ServiceClient, chatId: number, html: string): Promise<boolean> {
  const r = await sendTelegram(chatId, html);
  if (r.ok) {
    await supabase.rpc("telegram_mark_sent", { p_chat: chatId, p_error: null });
    return true;
  }
  if (isChatGone(r)) {
    await supabase.rpc("telegram_set_active", { p_chat: chatId, p_active: false, p_error: r.description });
  } else {
    await supabase.rpc("telegram_mark_sent", { p_chat: chatId, p_error: r.description });
  }
  return false;
}

export type SendRun = { sent: number; failed: number; summary: string };

/**
 * Утренний или вечерний отчёт всем, кто на него подписан. onlyChat -- один
 * чат (команда /report или кнопка «Прислать сейчас»): тогда подписка на этот
 * вид отчёта не нужна, достаточно быть активным получателем.
 */
export async function sendReports(
  supabase: ServiceClient,
  kind: ReportKind,
  opts: { onlyChat?: number; today?: string } = {}
): Promise<SendRun> {
  if (!telegramToken()) return { sent: 0, failed: 0, summary: "Telegram: токен бота не задан (Настройки -> Подключения)" };
  const today = opts.today ?? (await companyNow(supabase)).today;
  let list = await targets(supabase, opts.onlyChat != null ? "any" : kind);
  if (opts.onlyChat != null) list = list.filter((x) => Number(x.chat_id) === opts.onlyChat);
  if (list.length === 0) return { sent: 0, failed: 0, summary: "Telegram: получателей нет" };

  const digest = await loadDigest(supabase, kind, today);
  let sent = 0;
  let failed = 0;
  for (const target of list) {
    const html = formatReport(digest, kind, target.lang === "tj" ? "tj" : "ru", target.finance);
    if (await deliver(supabase, Number(target.chat_id), html)) sent++;
    else failed++;
  }
  const label = kind === "morning" ? "утренний отчёт" : "итоги дня";
  return { sent, failed, summary: `Telegram, ${label}: отправлено ${sent}${failed ? `, ошибок ${failed}` : ""}` };
}

export async function sendBackupStatus(supabase: ServiceClient, outcome: BackupOutcome): Promise<SendRun> {
  if (!telegramToken()) return { sent: 0, failed: 0, summary: "" };
  const list = await targets(supabase, "backup");
  let sent = 0;
  let failed = 0;
  for (const target of list) {
    if (await deliver(supabase, Number(target.chat_id), formatBackupStatus(outcome, target.lang === "tj" ? "tj" : "ru"))) sent++;
    else failed++;
  }
  return { sent, failed, summary: list.length ? `статус бэкапа в Telegram: ${sent}` : "" };
}
