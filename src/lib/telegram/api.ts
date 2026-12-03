import { cfg } from "@/lib/serverConfig";

// Telegram Bot API -- только fetch, без библиотек: работает и на Node, и на
// Cloudflare Workers. Токен бота -- Настройки -> Подключения (crm.app_secrets,
// видит только сервер) или переменная TELEGRAM_BOT_TOKEN; в браузер он не
// попадает.

export function telegramToken(): string | null {
  const t = cfg("telegram_bot_token");
  return t ? t : null;
}

export type TgResult<T> = { ok: true; result: T } | { ok: false; status: number; description: string };

export async function tg<T = unknown>(method: string, payload: Record<string, unknown> = {}): Promise<TgResult<T>> {
  const token = telegramToken();
  if (!token) return { ok: false, status: 0, description: "токен Telegram-бота не задан (Настройки -> Подключения)" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = (await res.json().catch(() => null)) as
      | { ok: boolean; result?: T; description?: string; error_code?: number }
      | null;
    if (json?.ok) return { ok: true, result: json.result as T };
    return {
      ok: false,
      status: json?.error_code ?? res.status,
      description: json?.description ?? `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, status: 0, description: err instanceof Error ? err.message : "сеть недоступна" };
  }
}

// Длинный отчёт режется по строкам: у Telegram предел 4096 символов.
export async function sendTelegram(chatId: number | string, html: string): Promise<TgResult<unknown>> {
  const chunks: string[] = [];
  let cur = "";
  for (const line of html.split("\n")) {
    if (cur.length + line.length + 1 > 3900 && cur) {
      chunks.push(cur);
      cur = "";
    }
    cur += (cur ? "\n" : "") + line;
  }
  if (cur) chunks.push(cur);
  let last: TgResult<unknown> = { ok: true, result: null };
  for (const text of chunks) {
    last = await tg("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    if (!last.ok) return last;
  }
  return last;
}

// Человек заблокировал бота / удалил чат: слать дальше бессмысленно.
export function isChatGone(r: TgResult<unknown>): boolean {
  return !r.ok && (r.status === 403 || /chat not found|bot was blocked|user is deactivated/i.test(r.description));
}

// Секрет вебхука: Telegram присылает его в заголовке
// X-Telegram-Bot-Api-Secret-Token, чужой запрос без него отбрасывается.
// Свой (TELEGRAM_WEBHOOK_SECRET) или выведенный из токена -- лишней
// переменной заводить не обязательно.
export async function telegramWebhookSecret(): Promise<string | null> {
  const own = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (own) return own.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 256) || null;
  const token = telegramToken();
  if (!token) return null;
  const data = new TextEncoder().encode(`crm-telegram-webhook:${token}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function escapeHtml(s: string | null | undefined): string {
  return (s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Сравнение секретов без утечки по времени.
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
