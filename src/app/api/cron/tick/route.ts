import { NextResponse } from "next/server";
import { getServiceClient, missingServiceEnv } from "@/lib/supabase/serviceClient";
import { runTick } from "@/lib/jobs/tick";
import { safeEqual } from "@/lib/telegram/api";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Будильник фоновых задач: SMS после оплаты, отчёты в Telegram, ночной бэкап.
// Вызывается раз в 5 минут -- Supabase pg_cron (блок 089) или любой внешний
// планировщик -- с заголовком Authorization: Bearer <CRON_SECRET>.
// Без CRON_SECRET отказывает всем: тут ключ сервиса и платный SMS-шлюз.
async function handle(request: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  try {
    return NextResponse.json(await runTick(supabase));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
