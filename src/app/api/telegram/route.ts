import { NextResponse } from "next/server";
import {
  adminErrorMessage,
  checkAdmin,
  getServiceClient,
  getUserScopedClient,
  missingServiceEnv,
} from "@/lib/supabase/serviceClient";
import { sendTelegram, telegramToken, telegramWebhookSecret, tg } from "@/lib/telegram/api";
import { BOT_TEXT } from "@/lib/telegram/report";
import { sendReports } from "@/lib/telegram/send";
import { loadServerConfig } from "@/lib/serverConfig";
import { ensureAutomation, siteOrigin } from "@/lib/jobs/automation";

export const dynamic = "force-dynamic";

// Настройки -> Telegram (только админ):
//   status -- есть ли токен, какой бот, куда смотрит вебхук, кто подключён;
//   setup  -- направить бота на этот сайт (setWebhook с секретом);
//   link   -- ссылка-приглашение для сотрудника;
//   send   -- прислать сводку / проверку связи в один чат сейчас.
// Подписки получателей админ меняет прямо в таблице (RLS: только админ).

type Body = {
  action?: string;
  userId?: string;
  lang?: string;
  morning?: boolean;
  evening?: boolean;
  backup?: boolean;
  chatId?: number;
  kind?: string;
};

function appOrigin(request: Request): string {
  return siteOrigin(request);
}

export async function POST(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  const admin = await checkAdmin(supabase, request);
  if (!admin.ok) return NextResponse.json({ error: adminErrorMessage(admin) }, { status: 403 });
  const body = ((await request.json().catch(() => ({}))) ?? {}) as Body;
  await loadServerConfig(supabase);
  const hasToken = !!telegramToken();

  if (body.action === "status") {
    // A saved token is enough: the bot gets pointed at this site and the
    // background jobs switched on without a button.
    if (hasToken) await ensureAutomation(supabase, appOrigin(request));
    const webhookUrl = `${appOrigin(request)}/api/telegram/webhook`;
    let bot: { username: string } | null = null;
    let botError: string | null = null;
    let webhook: { url: string; pending: number; lastError: string | null } | null = null;
    if (hasToken) {
      const me = await tg<{ username: string }>("getMe");
      if (me.ok) bot = { username: me.result.username };
      else botError = me.description;
      const info = await tg<{ url: string; pending_update_count: number; last_error_message?: string }>("getWebhookInfo");
      if (info.ok) {
        webhook = {
          url: info.result.url,
          pending: info.result.pending_update_count,
          lastError: info.result.last_error_message ?? null,
        };
      }
      if (bot) {
        await supabase.from("settings").update({ tg_bot_username: bot.username }).eq("id", true);
      }
    }
    const [{ data: recipients }, { data: people }, users] = await Promise.all([
      supabase
        .from("telegram_recipients")
        .select("id, chat_id, user_id, label, lang, morning, evening, backup, active, linked_at, last_sent_at, last_error")
        .order("linked_at", { ascending: true }),
      supabase.from("profiles").select("id, role").in("role", ["admin", "director"]),
      supabase.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);
    const emails = new Map((users.data?.users ?? []).map((u) => [u.id, u.email ?? null]));
    return NextResponse.json({
      hasToken,
      bot,
      botError,
      webhook,
      webhookUrl,
      webhookOk: !!webhook && webhook.url === webhookUrl,
      recipients: (recipients ?? []).map((r) => ({ ...r, chat_id: Number(r.chat_id), email: emails.get(r.user_id as string) ?? null })),
      candidates: (people ?? []).map((p) => ({ id: p.id, role: p.role, email: emails.get(p.id as string) ?? null })),
    });
  }

  if (!hasToken) {
    return NextResponse.json(
      { error: "Не задан TELEGRAM_BOT_TOKEN в переменных окружения сервера (токен выдаёт @BotFather)." },
      { status: 400 }
    );
  }

  if (body.action === "setup") {
    const url = `${appOrigin(request)}/api/telegram/webhook`;
    if (!url.startsWith("https://")) {
      return NextResponse.json({ error: `Telegram принимает только https-адрес, а этот сайт открыт как ${url}` }, { status: 400 });
    }
    const r = await tg("setWebhook", {
      url,
      secret_token: await telegramWebhookSecret(),
      allowed_updates: ["message", "my_chat_member"],
      drop_pending_updates: true,
    });
    if (!r.ok) return NextResponse.json({ error: r.description }, { status: 400 });
    const me = await tg<{ username: string }>("getMe");
    if (me.ok) await supabase.from("settings").update({ tg_bot_username: me.result.username }).eq("id", true);
    return NextResponse.json({ ok: true, url });
  }

  if (body.action === "link") {
    // Код создаёт сама база от имени админа (crm.telegram_create_link).
    const asAdmin = getUserScopedClient(request);
    if (!asAdmin) return NextResponse.json({ error: "Сессия не передана" }, { status: 401 });
    const { data: code, error } = await asAdmin.rpc("telegram_create_link", {
      p_user: body.userId,
      p_lang: body.lang === "tj" ? "tj" : "ru",
      p_morning: body.morning ?? true,
      p_evening: body.evening ?? true,
      p_backup: body.backup ?? false,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    let username = (await supabase.from("settings").select("tg_bot_username").maybeSingle()).data?.tg_bot_username as
      | string
      | null;
    if (!username) {
      const me = await tg<{ username: string }>("getMe");
      if (me.ok) username = me.result.username;
    }
    if (!username) return NextResponse.json({ error: "Не удалось узнать имя бота" }, { status: 400 });
    return NextResponse.json({ ok: true, url: `https://t.me/${username}?start=${code}`, expiresHours: 24 });
  }

  if (body.action === "send") {
    const chatId = Number(body.chatId);
    if (!Number.isFinite(chatId)) return NextResponse.json({ error: "Нет чата" }, { status: 400 });
    const { data: rec } = await supabase.from("telegram_recipients").select("lang").eq("chat_id", chatId).maybeSingle();
    if (!rec) return NextResponse.json({ error: "Чат не подключён" }, { status: 404 });
    if (body.kind === "test") {
      const r = await sendTelegram(chatId, BOT_TEXT[rec.lang === "tj" ? "tj" : "ru"].test);
      return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.description }, { status: 400 });
    }
    try {
      const run = await sendReports(supabase, body.kind === "evening" ? "evening" : "morning", { onlyChat: chatId });
      if (run.sent === 0) return NextResponse.json({ error: run.summary }, { status: 400 });
      return NextResponse.json({ ok: true, summary: run.summary });
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
}
