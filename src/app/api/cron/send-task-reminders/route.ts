import { NextResponse } from "next/server";
import { getServiceClient, missingServiceEnv } from "@/lib/supabase/serviceClient";
import { sendTaskReminders } from "@/lib/sms/sendTaskReminders";
import { cronSecrets, loadServerConfig } from "@/lib/serverConfig";
import { safeEqual } from "@/lib/telegram/api";

export const dynamic = "force-dynamic";

// Старый ежедневный запуск для Vercel Cron (vercel.json). Та же работа идёт
// раз в день и из /api/cron/tick, так что на любом хостинге хватает кнопки
// «Включить фоновые задачи». Повторный запуск в тот же день ничего не
// задваивает: у задачи своя отметка reminder_sent_at.
export async function GET(request: Request) {
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  // Fail closed: no secret configured -> every request is refused.
  await loadServerConfig(supabase);
  const auth = request.headers.get("authorization") ?? "";
  if (!cronSecrets().some((secret) => safeEqual(auth, `Bearer ${secret}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const run = await sendTaskReminders(supabase);
  return NextResponse.json(run, { status: run.ok ? 200 : 500 });
}
