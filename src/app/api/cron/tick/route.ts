import { NextResponse } from "next/server";
import { getServiceClient, missingServiceEnv } from "@/lib/supabase/serviceClient";
import { runTick } from "@/lib/jobs/tick";
import { safeEqual } from "@/lib/telegram/api";
import { cronSecrets, loadServerConfig } from "@/lib/serverConfig";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Будильник фоновых задач: SMS после оплаты, отчёты в Telegram, ночной бэкап.
// Вызывается раз в 5 минут -- Supabase pg_cron (блоки 089, 092) или любой
// внешний планировщик -- с заголовком Authorization: Bearer <секрет>.
// Секрет -- тот, что придумала кнопка «Включить фоновые задачи» (Настройки ->
// Подключения), или старая переменная CRON_SECRET. Без секрета отказывает
// всем: тут ключ сервиса и платный SMS-шлюз.
async function handle(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  await loadServerConfig(supabase);
  const auth = request.headers.get("authorization") ?? "";
  if (!cronSecrets().some((secret) => safeEqual(auth, `Bearer ${secret}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await runTick(supabase));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
