import { NextResponse } from "next/server";
import { sendPaymentReminders, recordRun } from "@/lib/sms/sendPaymentReminders";
import { getServiceClient, missingServiceEnv } from "@/lib/supabase/serviceClient";
import { cronSecrets, loadServerConfig } from "@/lib/serverConfig";
import { safeEqual } from "@/lib/telegram/api";

export const dynamic = "force-dynamic";

// The nightly run. All the actual work lives in lib/sms/sendPaymentReminders
// so the "Отправить сейчас" button in Settings executes the identical code
// path -- if it works there, it works here.
export async function GET(request: Request) {
  // Fail closed: if CRON_SECRET isn't configured, reject every request
  // instead of skipping the check. This endpoint holds the service-role key
  // and sends SMS through a paid gateway -- leaving it reachable with no
  // secret set at all would let anyone on the internet trigger it.
  //
  // NOTE: this is also the single most common reason the whole feature looks
  // dead. Vercel only attaches `Authorization: Bearer <CRON_SECRET>` to cron
  // invocations when that variable exists in the project, so with it unset
  // every nightly run got a 401 and nothing was ever sent. /api/sms/status
  // now reports this state so it is visible in Settings instead of silent.
  // The same run also happens once a day from /api/cron/tick, so the button
  // «Включить фоновые задачи» is enough on any hosting; Vercel Cron may still
  // call this. Twice a day sends nothing twice (each installment has its own
  // sent-marker).
  const supabase = getServiceClient();
  if (!supabase) return NextResponse.json({ error: missingServiceEnv() }, { status: 500 });
  await loadServerConfig(supabase);
  const auth = request.headers.get("authorization") ?? "";
  if (!cronSecrets().some((secret) => safeEqual(auth, `Bearer ${secret}`))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const run = await sendPaymentReminders(supabase);
  await recordRun(supabase, run);
  return NextResponse.json(run);
}
