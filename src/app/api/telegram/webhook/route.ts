import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/serviceClient";
import { safeEqual, sendTelegram, telegramWebhookSecret } from "@/lib/telegram/api";
import { BOT_TEXT, linkedText, type TgLang } from "@/lib/telegram/report";
import { sendReports } from "@/lib/telegram/send";
import { loadServerConfig } from "@/lib/serverConfig";

export const dynamic = "force-dynamic";

// Вебхук бота. Telegram присылает сюда сообщения из чатов с ботом.
//   /start <код>  -- привязать чат по ссылке-приглашению из Настроек;
//   /stop         -- отписаться;
//   /report       -- прислать сводку сейчас (только подключённым).
// Чужие запросы (без секретного заголовка, который знает только Telegram)
// отбрасываются. Отвечаем всегда 200: иначе Telegram будет повторять.

type Update = {
  message?: {
    text?: string;
    chat: { id: number; type: string; title?: string; username?: string; first_name?: string; last_name?: string };
    from?: { language_code?: string };
  };
  my_chat_member?: {
    chat: { id: number };
    new_chat_member?: { status?: string };
  };
};

const ok = () => NextResponse.json({ ok: true });

export async function POST(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return ok();
  // the bot token (and so the webhook secret) may be saved on the site
  await loadServerConfig(supabase);
  const expected = await telegramWebhookSecret();
  const got = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!expected || !safeEqual(got, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const update = (await request.json().catch(() => null)) as Update | null;
  if (!update) return ok();

  // Бота заблокировали или выгнали из группы.
  const member = update.my_chat_member;
  if (member && ["kicked", "left"].includes(member.new_chat_member?.status ?? "")) {
    await supabase.rpc("telegram_set_active", { p_chat: member.chat.id, p_active: false, p_error: "бот заблокирован в чате" });
    return ok();
  }

  const msg = update.message;
  const text = msg?.text?.trim();
  if (!msg || !text || !text.startsWith("/")) return ok();
  const chatId = msg.chat.id;
  const [cmdRaw, arg] = text.split(/\s+/, 2);
  const cmd = cmdRaw.split("@")[0].toLowerCase();

  const { data: rec } = await supabase
    .from("telegram_recipients")
    .select("lang, active")
    .eq("chat_id", chatId)
    .maybeSingle();
  const guess: TgLang = msg.from?.language_code === "tg" ? "tj" : "ru";
  const lang: TgLang = rec?.lang === "tj" ? "tj" : rec?.lang === "ru" ? "ru" : guess;
  const t = BOT_TEXT[lang];

  if (cmd === "/start") {
    if (!arg) {
      await sendTelegram(chatId, rec?.active ? t.help : t.notLinked);
      return ok();
    }
    const label =
      msg.chat.type === "private"
        ? [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(" ") + (msg.chat.username ? ` @${msg.chat.username}` : "")
        : msg.chat.title ?? "";
    const { data } = await supabase.rpc("telegram_redeem", {
      p_code: arg.replace(/[^0-9a-f]/gi, "").slice(0, 64),
      p_chat: chatId,
      p_label: label.trim() || String(chatId),
    });
    const r = data as { ok: boolean; reason?: string; lang?: TgLang; morning?: boolean; evening?: boolean; backup?: boolean } | null;
    if (r?.ok) {
      const l: TgLang = r.lang === "tj" ? "tj" : "ru";
      await sendTelegram(chatId, linkedText(l, { morning: !!r.morning, evening: !!r.evening, backup: !!r.backup }));
    } else {
      await sendTelegram(chatId, r?.reason === "no_role" ? t.noRole : t.badCode);
    }
    return ok();
  }

  if (cmd === "/stop") {
    if (rec) await supabase.rpc("telegram_set_active", { p_chat: chatId, p_active: false, p_error: null });
    await sendTelegram(chatId, rec ? t.stopped : t.notLinked);
    return ok();
  }

  if (cmd === "/report") {
    if (!rec?.active) {
      await sendTelegram(chatId, t.notLinked);
      return ok();
    }
    const { data: now } = await supabase.rpc("company_now");
    const time = (now as { time?: string } | null)?.time ?? "12:00";
    // До обеда -- утренняя сводка (вчера + сегодня), после -- итоги дня.
    const kind = time < "14:00" ? "morning" : "evening";
    const run = await sendReports(supabase, kind, { onlyChat: chatId }).catch(() => null);
    if (!run || run.sent === 0) await sendTelegram(chatId, t.noRole);
    return ok();
  }

  await sendTelegram(chatId, rec?.active ? t.help : t.notLinked);
  return ok();
}
